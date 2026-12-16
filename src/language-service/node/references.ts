import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type * as ast from '../../compiler/ast.ts'
import { check } from '../../compiler/checker/checker.ts'
import type { SymbolReference } from '../../compiler/checker/navigation.ts'
import type { CoreCompileOptions } from '../../compiler/compile.ts'
import { prepareCheck } from '../../compiler/prepare-check.ts'
import { tokenize } from '../../compiler/lexer/lexer.ts'
import { ImportLocations, location, type EditorLocation } from './navigation.ts'
import { parse } from '../../compiler/parser/parser.ts'
import { packageRoot, rookFiles } from '../../project/project-modules.ts'
import { SourceFile } from '../../compiler/source.ts'
import { forEachChild } from '../../compiler/ast/walk.ts'

export interface ReferenceOptions {
  filename?: string
  root?: string
  markup?: CoreCompileOptions['markup']
  /** The contents of open documents, including edits not yet saved to disk. */
  documents?: ReadonlyMap<string, string>
}

export interface ReferenceLocation extends EditorLocation {
  declaration: boolean
  replacement?: string
}

interface Entry {
  name: ast.Identifier
  key: string
  declaration: boolean
  tag?: boolean
  replacement?: string
}

interface ModuleIndex {
  file: SourceFile
  entries: Entry[]
}

type CompileOptionsFor = (filename: string | undefined) => CoreCompileOptions

export function referenceSearch(
  source: string,
  offset: number,
  options: ReferenceOptions,
  compileOptions: CompileOptionsFor,
  newName?: string,
): ReferenceLocation[] {
  const filename = options.filename && resolve(options.filename)
  const keyOf = ({ filename, start }: EditorLocation) =>
    `${filename ?? ''}\0${start.line}:${start.column}`
  const read = (path: string) =>
    path === filename ? source : (options.documents?.get(path) ?? readFileSync(path, 'utf8'))

  function index(source: string, path?: string): ModuleIndex {
    const core = compileOptions(path)
    const file = new SourceFile(path ?? '', source)
    const { program } = parse(source, { markup: core.markup, preserveHooks: true })
    const imports = new ImportLocations(file, program, options.markup, read)
    const { checkOptions } = prepareCheck(program, core)
    const { references = [] } = check(program, { ...checkOptions, navigationAll: true })
    const entries = new Map<number, Entry>()
    const namespaces = new Map<number, ast.StringLiteral>()

    const local = (name: ast.Identifier) => location(file, name, path)
    const add = (name: ast.Identifier, target: EditorLocation, declaration = false) =>
      entries.set(name.start, { name, key: keyOf(target), declaration })

    for (const stmt of program.body) {
      if (stmt.kind !== 'ImportDeclaration' && stmt.kind !== 'ExportFromDeclaration') continue

      const named = stmt.kind === 'ImportDeclaration' ? stmt.namedImports : stmt.specifiers
      const ns = stmt.kind === 'ImportDeclaration' ? stmt.namespaceImport : null

      if (ns) namespaces.set(ns.start, stmt.source)
      for (const specifier of named ?? []) {
        const { imported, local: alias } = specifier
        const target = imports.follow(
          { name: imported, exported: imported.name, module: stmt.source },
          undefined,
          true,
        )

        if (alias.start !== imported.start) {
          add(alias, local(alias), true)
        }

        if (target) add(imported, target.location)
      }
    }

    const binding = new Map<number, SymbolReference>()

    for (const ref of references) {
      const { declaration } = ref
      const name = propertyName(ref.name)

      binding.set(name.start, ref)
      if (entries.has(name.start)) continue

      const target = entries.get(declaration.start)

      if (target && !target.declaration) {
        entries.set(name.start, { name, key: target.key, declaration: false })
      } else {
        add(name, local(declaration), name.start === declaration.start)
      }
    }

    const visit = (node: ast.Node): void => {
      forEachChild(node, visit)
      if (node.kind === 'Property' && node.shorthand && newName !== undefined) {
        const entry = entries.get(node.value.start)

        if (entry)
          entry.replacement = `${node.key.kind === 'Identifier' ? node.key.name : node.key.value}: ${newName}`
      }

      if (node.kind === 'MemberExpression' && node.object.kind === 'Identifier') {
        const ref = binding.get(node.object.start)
        const module = ref && namespaces.get(ref.declaration.start)

        if (module) {
          const target = imports.follow(
            { name: node.property, exported: node.property.name, module },
            undefined,
            true,
          )

          if (target) add(node.property, target.location)
        }
      }

      if (node.kind === 'ComponentDeclaration') {
        const entry = entries.get(node.name.start)

        if (entry) entry.tag = true
      }

      if (node.kind === 'ElementExpression' && node.tag) {
        const ref = binding.get(node.tag.start)
        const imported = ref && imports.follow(imports.at(ref.declaration.start), 'value')

        if (imported?.declaration?.kind === 'ComponentDeclaration') {
          const params = imported.declaration.params

          for (const attribute of node.attributes) {
            if (attribute.kind !== 'JsxAttribute') continue

            const name = propertyName(attribute.name)
            const param = params.find((param) => param.name.name === name.name)

            if (param) add(name, location(imported.file, param.name, imported.file.name))
          }
        }

        // The parser validates the closing name but only keeps the opening name.
        const open = entries.get(node.tag.start)
        const tail = /<\/([\p{ID_Continue}.$:-]+)\s*>$/u.exec(source.slice(node.tag.end, node.end))
        const reference =
          open ??
          (node.value?.kind === 'MemberExpression'
            ? entries.get(node.value.property.start)
            : undefined)

        if (open && node.value === null) open.tag = true
        if (node.value?.kind === 'MemberExpression' && tail) {
          const object = node.value.object

          if (object.kind === 'Identifier') {
            const objectEntry = entries.get(object.start)
            const start = node.end - tail[0].length + 2

            if (objectEntry) {
              entries.set(start, {
                ...objectEntry,
                name: { ...object, start, end: start + object.name.length },
              })
            }
          }
        }

        if (tail && reference) {
          const start = reference.name.start + node.end - tail[0].length + 2 - node.tag.start

          entries.set(start, {
            ...reference,
            name: { ...reference.name, start, end: start + reference.name.name.length },
          })
        }
      }
    }

    visit(program)

    return { file, entries: [...entries.values()] }
  }

  const current = index(source, filename)
  const selected =
    current.entries.find(({ name }) => name.start <= offset && offset < name.end) ??
    current.entries.find(({ name }) => offset === name.end)

  if (!selected) return []
  if (newName === selected.name.name) return []
  if (
    newName !== undefined &&
    (!/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(newName) ||
      newName === '_' ||
      newName.startsWith('$$') ||
      tokenize(newName).tokens[0]?.kind !== 'Identifier')
  ) {
    throw new Error('enter a valid rook identifier')
  }

  const root = filename && (options.root ? resolve(options.root) : packageRoot(filename))
  const keyPath = selected.key.split('\0', 1)[0]

  if (root && newName !== undefined && keyPath && !inside(root, keyPath)) {
    throw new Error('the declaration is outside the project')
  }

  const modules = [current]

  // Local names can be found in a single file. Exported declarations may be used by any
  // module in the project, including through a barrel.
  if (
    filename &&
    root &&
    (keyPath !== filename || exported(source, selected.key, filename, compileOptions(filename)))
  ) {
    for (const path of projectSources(root, options.documents)) {
      if (path === filename) continue

      let contents: string

      try {
        contents = read(path)
      } catch {
        continue
      }

      if (contents.includes(selected.name.name)) modules.push(index(contents, path))
    }
  }

  return modules.flatMap(({ file, entries }) => {
    const matches = entries.filter(({ key }) => key === selected.key)

    if (newName !== undefined && matches.length > 0) {
      if (matches.some(({ tag }) => tag) && !/^[A-Z]/.test(newName)) {
        throw new Error('a component tag must start with a capital letter')
      }

      const owned = new Set(matches.map(({ name }) => name.start))
      const collision = tokenize(file.text).tokens.some(
        ({ kind, text, start }) =>
          (kind === 'Identifier' || kind === 'JsxName') && text === newName && !owned.has(start),
      )

      if (collision)
        throw new Error(`"${newName}" is already used in ${file.name || 'this document'}`)
    }

    return matches
      .sort((a, b) => a.name.start - b.name.start)
      .map(({ name, declaration, replacement }) => ({
        ...location(file, name, file.name || undefined),
        declaration,
        ...(replacement && { replacement }),
      }))
  })
}

function inside(root: string, path: string): boolean {
  const name = relative(root, path)

  return name !== '..' && !name.startsWith(`..${sep}`) && !name.startsWith(sep)
}

function projectSources(root: string, documents: ReferenceOptions['documents']): Set<string> {
  const paths = rookFiles(root, { nested: true, limit: Infinity })

  return new Set([
    ...paths,
    ...[...(documents?.keys() ?? [])].filter((path) => path.endsWith('.rk') && inside(root, path)),
  ])
}

function exported(source: string, key: string, path: string, options: CoreCompileOptions): boolean {
  const { program } = parse(source, { markup: options.markup })
  const file = new SourceFile(path, source)

  return program.body.some((stmt) => {
    const names =
      stmt.kind === 'ExportFromDeclaration'
        ? (stmt.specifiers ?? []).map(({ local }) => local)
        : 'exported' in stmt && stmt.exported
          ? 'names' in stmt
            ? stmt.names
            : stmt.kind === 'ComponentDeclaration'
              ? [stmt.name, ...stmt.params.map(({ name }) => name)]
              : 'name' in stmt
                ? [stmt.name]
                : []
          : []

    return names.some((name) => {
      const start = file.position(name.start)

      return key === `${path}\0${start.line}:${start.column}`
    })
  })
}

function propertyName(id: ast.Identifier): ast.Identifier {
  return id.name.startsWith('bind:') ? { ...id, name: id.name.slice(5), start: id.start + 5 } : id
}
