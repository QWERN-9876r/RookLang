import { dirname, relative, resolve, sep } from 'node:path'
import { resolveRookModule } from '../../project/aliases.ts'
import { exportsOf, packageRoot, projectExports, rookFiles } from '../../project/project-modules.ts'
import { compilerExports } from '../../compiler/checker/compiler-api.ts'
import { tokenize } from '../../compiler/lexer/lexer.ts'
import type { Token } from '../../compiler/lexer/token.ts'
import type { CompletionList } from '../completion.ts'

/** Keep the path to a directory's public entry short, including in automatic imports. */
export function modulePath(from: string, target: string): string {
  const path = relative(from, target).split(sep).join('/')
  const short = path === 'index.rk' ? '' : path.replace(/\/index\.rk$/, '')

  if (short === '..' || short.startsWith('../')) return short

  return './' + short
}

/** The cursor can be in a list of names before the parser has seen its closing brace or source. */
export function moduleCompletion(
  source: string,
  offset: number,
  filename: string,
): CompletionList | undefined {
  const { tokens } = tokenize(source)
  const start = tokens.findLastIndex(
    (t) => t.start < offset && (t.kind === 'import' || t.kind === 'export'),
  )

  if (start < 0) return undefined

  const statement = tokens.slice(start).filter((t) => t.kind !== ';' || t.text !== '')
  const word = statement.find((t) => t.start < offset && offset <= t.end)

  if (word?.kind === 'String') {
    const previous = statement[statement.indexOf(word) - 1]

    if (previous?.text !== 'from' && previous?.kind !== 'import') return undefined

    const closed = word.text.length > 1 && word.text.at(-1) === word.text[0]
    const end = closed ? word.end - 1 : word.end

    if (offset > end) return undefined

    return paths(filename, source.slice(word.start + 1, offset), word.start + 1, offset, end)
  }

  if (statement[1]?.kind !== '{' || offset < statement[1].end) return undefined

  const close = statement.findIndex((t) => t.kind === '}')
  const names = statement.slice(2, close < 0 ? undefined : close)

  if (close >= 0 && offset > statement[close]!.start) return undefined
  if (names.some((t) => !['Identifier', ',', 'EOF'].includes(t.kind))) return undefined

  const current = word?.kind === 'Identifier' ? word : undefined
  const previous = names.findLast((t) => t.end <= (current?.start ?? offset))

  if (previous && previous.kind !== ',') return undefined

  const from =
    close >= 0 && statement[close + 1]?.text === 'from' ? statement[close + 2] : undefined

  const unfinished = close < 0 && !source.slice(offset).trim()

  return exportedNames(filename, names, from, current, offset, unfinished)
}

function exportedNames(
  filename: string,
  names: Token[],
  from: Token | undefined,
  current: Token | undefined,
  offset: number,
  unfinished: boolean,
): CompletionList {
  const target = from?.kind === 'String' ? resolveRookModule(filename, from.value) : null
  const candidates = target ? exportsOf(target) : from ? [] : projectExports(filename)
  const used = new Set(
    names
      .filter(
        (t, i) =>
          t !== current && t.kind === 'Identifier' && (i === 0 || names[i - 1]?.kind === ','),
      )
      .map((t) => t.text),
  )

  if (from?.kind === 'String' && from.value === 'rooklang/compiler') {
    const items = [...compilerExports().types.keys()]
      .filter((name) => !used.has(name))
      .map((name) => ({ name, kind: 'type' as const }))

    return {
      start: current?.start ?? offset,
      end: offset,
      replaceEnd: current?.end ?? offset,
      items,
    }
  }

  const added = new Set<string>()
  const items: CompletionList['items'] = []
  const base = dirname(resolve(filename))

  const matches = new Map<string, Set<string>>()

  for (const entry of candidates) {
    const exported = matches.get(entry.path) ?? new Set<string>()

    exported.add(entry.name)
    matches.set(entry.path, exported)
  }

  for (const { name, kind, path } of candidates) {
    if (used.has(name) || path === resolve(filename)) continue
    if (![...used].every((item) => matches.get(path)?.has(item))) continue

    const detail = modulePath(base, path)
    const insertText = unfinished ? `${name} } from ${JSON.stringify(detail)}` : name

    if (added.has(insertText)) continue

    added.add(insertText)
    items.push({ name, kind, detail, insertText })
  }

  return { start: current?.start ?? offset, end: offset, replaceEnd: current?.end ?? offset, items }
}

function paths(
  filename: string,
  prefix: string,
  start: number,
  end: number,
  replaceEnd: number,
): CompletionList {
  const root = packageRoot(resolve(filename))
  const absolute = prefix.startsWith('/')
  const base = absolute ? root : dirname(resolve(filename))
  const items: CompletionList['items'] = []

  for (const file of rookFiles(root)) {
    if (file === resolve(filename)) continue

    const path = modulePath(base, file)
    const name = absolute ? '/' + path.slice(2) : path

    if (name.startsWith(prefix)) items.push({ name, kind: 'literal' })
  }

  return { start, end, replaceEnd, items }
}
