import { dirname, resolve } from 'node:path'
import { modulePath } from './module-completion.ts'
import { resolveRookModule } from '../../project/aliases.ts'
import type * as ast from '../../compiler/ast.ts'
import type { Completion, TextEdit } from '../../compiler/checker/checker.ts'
import type { CompletionList } from '../completion.ts'
import { markupFor } from '../../project/config.ts'
import { parse } from '../../compiler/parser/parser.ts'
import { projectExports, type ExportSpace } from '../../project/project-modules.ts'

// Imports that the editor writes: completion offers the names that other `.rk` modules of the
// package export, and choosing one adds it to the imports of the module; a name that is not
// defined gets a quick fix that imports it. The import goes into an `import { ... }` of the same
// module if there is one, else on a line of its own after the last import.

/** A fix of a diagnostic: the import of the name from one module. */
export interface ImportFix {
  title: string
  edit: TextEdit
}

const SPACES: Partial<Record<NonNullable<CompletionList['context']>, ExportSpace>> = {
  value: 'value',
  type: 'type',
  tag: 'tag',
  decorator: 'decorator',
}

/** The names of other modules that fit where the cursor is and that are not in scope there. */
export function importCompletions(
  source: string,
  filename: string,
  list: CompletionList,
): Completion[] {
  const space = list.context && SPACES[list.context]

  if (!space) return []

  const scope = importsOf(source, filename)
  const known = new Set([...list.items.map((item) => item.name), ...scope.names])
  const candidates = projectExports(filename).filter(
    (each) => each.spaces.includes(space) && !known.has(each.name),
  )

  if (candidates.length === 0) return []

  const imported = new Set(scope.nodes.map(([, path]) => path))

  candidates.sort((a, b) => Number(imported.has(b.path)) - Number(imported.has(a.path)))

  return candidates.map((each) => {
    const specifier = specifierOf(filename, each.path, scope)

    return {
      name: each.name,
      kind: each.kind,
      import: { specifier, edit: importEdit(source, scope, each.name, specifier, each.path) },
    }
  })
}

const UNDEFINED: [RegExp, ExportSpace][] = [
  [/^"(.+)" is not defined$/, 'value'],
  [/^unknown type "(.+)"$/, 'type'],
  [/^unknown component <(.+)>$/, 'tag'],
  [/^unknown decorator @(.+)$/, 'decorator'],
]

/** For an error about a name that is not defined, the imports of the modules that export it. */
export function importFixes(source: string, filename: string, message: string): ImportFix[] {
  for (const [pattern, space] of UNDEFINED) {
    const name = pattern.exec(message)?.[1]

    if (name === undefined) continue

    const scope = importsOf(source, filename)

    if (scope.names.includes(name)) return []

    return projectExports(filename)
      .filter((each) => each.name === name && each.spaces.includes(space))
      .map((each) => {
        const specifier = specifierOf(filename, each.path, scope)

        return {
          title: `Add import { ${name} } from ${JSON.stringify(specifier)}`,
          edit: importEdit(source, scope, name, specifier, each.path),
        }
      })
  }

  return []
}

interface Imports {
  nodes: [ast.ImportDeclaration, string | null][]
  names: string[]
  headerEnd: number
  statements: ast.Statement[]
}

/** The imports of the module, including the destinations of aliases. */
function importsOf(source: string, filename: string): Imports {
  const { program, comments } = parse(source, { markup: markupFor(filename) })
  const nodes = program.body.flatMap((statement): Imports['nodes'] => {
    if (statement.kind !== 'ImportDeclaration') return []

    const { value } = statement.source

    return [[statement, resolveRookModule(filename, value)]]
  })
  const names = nodes.flatMap(([node]) =>
    [
      node.defaultImport,
      node.namespaceImport,
      ...node.namedImports.map(({ local }) => local),
    ].flatMap((name) => (name ? [name.name] : [])),
  )
  const bom = source.startsWith('\uFEFF') ? 1 : 0
  let headerEnd = bom

  for (const comment of comments) {
    if (
      source.slice(headerEnd, comment.start).trim() !== '' ||
      source.startsWith('/**', comment.start)
    )
      break

    const eol = source.indexOf('\n', comment.end)
    const lineEnd = eol === -1 ? source.length : eol

    if (source.slice(comment.end, lineEnd).trim() !== '') break
    headerEnd = eol === -1 ? lineEnd : eol + 1
  }

  return { nodes, names, headerEnd, statements: program.body }
}

/** The path of a module as an import of the file `filename` writes it: "./card.rk". */
function specifierOf(filename: string, path: string, imports: Imports): string {
  const existing = imports.nodes.find(([, destination]) => destination === path)?.[0].source.value

  if (existing) return existing

  return modulePath(dirname(resolve(filename)), path)
}

function importEdit(
  source: string,
  { nodes, headerEnd, statements }: Imports,
  name: string,
  specifier: string,
  path: string,
): TextEdit {
  const same = nodes.find(([node, from]) => from === path && node.namedImports.length > 0)
  const last = same?.[0].namedImports.at(-1)

  if (last) return { start: last.end, end: last.end, text: `, ${name}` }

  const line = `import { ${name} } from ${JSON.stringify(specifier)}`
  const eol = /\r?\n/.exec(source)?.[0] ?? '\n'
  const after = nodes.at(-1)?.[0]

  if (!after) {
    const prefix = headerEnd > 0 && !/[\n\uFEFF]/.test(source[headerEnd - 1]!) ? eol : ''
    const gap = source.startsWith(eol, headerEnd) ? '' : eol

    return { start: headerEnd, end: headerEnd, text: prefix + line + eol + gap }
  }

  const end = source.indexOf('\n', after.end)
  const next = statements[statements.indexOf(after) + 1]

  if (next && (end === -1 || next.start < end)) {
    const whitespace = /[\t ]*$/.exec(source.slice(after.end, next.start))![0].length

    return { start: next.start - whitespace, end: next.start, text: eol + line + eol }
  }

  return end === -1
    ? { start: source.length, end: source.length, text: eol + line }
    : { start: end + 1, end: end + 1, text: line + eol }
}
