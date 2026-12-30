import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveRookModule } from '../../project/aliases.ts'
import type * as ast from '../../compiler/ast.ts'
import { check } from '../../compiler/checker/checker.ts'
import type { SymbolAt } from '../../compiler/checker/navigation.ts'
import type { SymbolDeclaration } from '../../compiler/checker/navigation-locations.ts'
import { awaitedResults } from '../../compiler/checker/promise.ts'
import {
  arrayOf,
  resultsToString,
  typeToString,
  UNKNOWN,
  type FunctionType,
} from '../../compiler/checker/types.ts'
import type { CoreCompileOptions } from '../../compiler/compile.ts'
import { prepareCheck } from '../../compiler/prepare-check.ts'
import { markupFor } from '../../project/config.ts'
import { listenerHover } from './listener-hover.ts'
import { parse } from '../../compiler/parser/parser.ts'
import { SourceFile } from '../../compiler/source.ts'

interface Position {
  line: number
  column: number
}

export interface EditorLocation {
  /** Omitted for a definition in the current document. */
  filename?: string
  /** One-based lines and columns. */
  start: Position
  end: Position
}

export interface NavigationResult {
  /** Offsets of the symbol in the current document. */
  start: number
  end: number
  detail?: string
  definition?: EditorLocation
}

type Space = NonNullable<SymbolAt['space']>

export function navigateModule(
  source: string,
  offset: number,
  options: CoreCompileOptions,
  filename?: string,
  markupOverride?: CoreCompileOptions['markup'],
): NavigationResult | null {
  const markup = options.markup ?? true
  const { program } = parse(source, { markup })
  const current = new SourceFile(filename ?? '', source)
  const imports = new ImportLocations(current, program, markupOverride)
  const atImport = imports.at(offset)
  const { checkOptions } = prepareCheck(program, options)
  const { symbol, types } = check(program, { ...checkOptions, navigationAt: offset })

  if (!symbol && !atImport) return null

  const name = symbol?.name ?? atImport!.name
  const target = symbol?.declaration
  const imported = imports.follow(target ? imports.at(target.start) : atImport, symbol?.space)
  const definition = imported?.location ?? (target ? location(current, target) : undefined)
  const declaration = symbol?.declarationNode ?? imported?.declaration
  const listener = symbol && listenerHover(program, symbol, types)
  const detail =
    listener && symbol ? `${symbol.name.name} ${listener}` : hoverDetail(name, declaration, symbol)

  return {
    start: name.start,
    end: name.end,
    ...(detail && { detail }),
    ...(definition && { definition }),
  }
}

function hoverDetail(
  name: ast.Identifier | ast.StringLiteral,
  declaration: SymbolDeclaration | undefined,
  symbol: SymbolAt | undefined,
): string | undefined {
  if (name.kind !== 'Identifier') return undefined

  const detail = symbol?.detail

  switch (declaration?.kind) {
    case 'TypeAliasDeclaration':
      return `type ${name.name}`

    case 'InterfaceDeclaration':
      return `interface ${name.name}`

    case 'ClassDeclaration':
      if (declaration.struct) return `struct ${name.name}`

      return `${declaration.abstract ? 'abstract ' : ''}${declaration.data ? 'data ' : ''}class ${name.name}`

    case 'ComponentDeclaration':
      return detail?.replace(/^comp\(/, `comp ${name.name}(`)

    case 'FuncDeclaration':
      return symbol?.signature && functionHover(name.name, declaration, symbol.signature)

    case 'VariableDeclaration':
      if (declaration.keyword !== 'const' && declaration.keyword !== 'let') {
        return `${declaration.keyword} ${name.name}${detail ? ` ${detail}` : ''}`
      }

      break

    default:
      break
  }

  if (
    !detail ||
    symbol?.space === 'type' ||
    detail === name.name ||
    detail === `class ${name.name}` ||
    detail.startsWith('dec ') ||
    detail.startsWith('comptime dec ')
  )
    return detail

  return `${name.name} ${detail}`
}

function functionHover(
  name: string,
  declaration: ast.FuncDeclaration,
  signature: FunctionType,
): string {
  const typeParams = signature.typeParams.map((param) =>
    param.constraint ? `${param.name} ${typeToString(param.constraint)}` : param.name,
  )
  const generics = typeParams.length ? `<${typeParams.join(', ')}>` : ''
  const params = declaration.params.map((param, i) => {
    const type =
      param.rest && signature.rest ? arrayOf(signature.rest) : (signature.params[i] ?? UNKNOWN)
    const rest = param.rest ? '...' : ''
    const defaultValue = param.defaultValue ? ' = ...' : ''

    return `${rest}${param.name.name} ${typeToString(type)}${defaultValue}`
  })
  const results = declaration.async ? awaitedResults(signature.results) : signature.results

  return `${declaration.comptime ? 'comptime ' : ''}${declaration.async ? 'async ' : ''}func ${name}${generics}(${params.join(', ')})${resultsToString(results)}`
}

export function location(file: SourceFile, span: ast.NodeBase, filename?: string): EditorLocation {
  return {
    ...(filename && { filename }),
    start: file.position(span.start),
    end: file.position(span.end),
  }
}

interface ImportLocation {
  module: ast.StringLiteral
  name: ast.Identifier | ast.StringLiteral
  exported?: string
}

interface ImportDefinition {
  location: EditorLocation
  file: SourceFile
  declaration?: ast.Statement
}

/** Resolves navigation through the same relative and aliased .rk paths as the compiler. */
export class ImportLocations {
  private readonly modules = new Map<string, { file: SourceFile; body: ast.Statement[] } | null>()
  private readonly file: SourceFile
  private readonly program: ast.Program
  private readonly read: (path: string) => string
  private readonly markup: CoreCompileOptions['markup']

  constructor(
    file: SourceFile,
    program: ast.Program,
    markup: CoreCompileOptions['markup'],
    read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
  ) {
    this.file = file
    this.program = program
    this.markup = markup
    this.read = read
    if (file.name) this.modules.set(resolve(file.name), { file, body: program.body })
  }

  at(offset: number): ImportLocation | undefined {
    const inside = ({ start, end }: ast.NodeBase) => start <= offset && offset <= end

    for (const statement of this.program.body) {
      if (statement.kind !== 'ImportDeclaration' && statement.kind !== 'ExportFromDeclaration')
        continue

      const module = statement.source

      if (!inside(statement)) continue
      if (inside(module)) return { module, name: module }
      if (
        statement.kind === 'ImportDeclaration' &&
        statement.namespaceImport &&
        inside(statement.namespaceImport)
      ) {
        return { module, name: statement.namespaceImport }
      }

      const specifiers =
        statement.kind === 'ImportDeclaration' ? statement.namedImports : statement.specifiers
      const specifier = specifiers?.find(({ imported, local }) => inside(imported) || inside(local))

      if (specifier) {
        const { imported, local } = specifier

        return { module, name: inside(local) ? local : imported, exported: imported.name }
      }
    }

    return undefined
  }

  follow(
    imported: ImportLocation | undefined,
    space?: Space,
    stopAtAlias = false,
  ): ImportDefinition | undefined {
    if (!this.file.name || !imported) return undefined

    const path = this.resolve(this.file.name, imported.module.value)

    if (!path) return undefined
    if (imported.exported !== undefined)
      return this.exported(path, imported.exported, space, new Set(), stopAtAlias)

    const module = this.module(path)

    if (module)
      return { location: location(module.file, { start: 0, end: 0 }, path), file: module.file }

    return undefined
  }

  private resolve(filename: string, specifier: string): string | null {
    return resolveRookModule(filename, specifier)
  }

  private module(path: string): { file: SourceFile; body: ast.Statement[] } | null {
    if (!this.modules.has(path)) {
      try {
        const file = new SourceFile(path, this.read(path))
        const { program } = parse(file.text, { markup: this.markup ?? markupFor(path) })

        this.modules.set(path, { file, body: program.body })
      } catch {
        this.modules.set(path, null)
      }
    }

    return this.modules.get(path) ?? null
  }

  private exported(
    path: string,
    name: string,
    space: Space | undefined,
    seen: Set<string>,
    stopAtAlias: boolean,
  ): ImportDefinition | undefined {
    const key = `${path}\0${name}`

    if (seen.has(key)) return undefined
    seen.add(key)

    const module = this.module(path)

    if (!module) return undefined

    const forwards: ast.ExportFromDeclaration[] = []

    for (const statement of module.body) {
      const definition = exportedName(statement, name, space)

      if (definition)
        return {
          location: location(module.file, definition, path),
          file: module.file,
          declaration: statement,
        }
      if (statement.kind === 'ExportFromDeclaration') forwards.push(statement)
    }

    // Explicit exports take precedence over star exports of the same name.
    const ordered = forwards.toSorted(
      (a, b) => Number(a.specifiers === null) - Number(b.specifiers === null),
    )

    for (const statement of ordered) {
      const specifier = statement.specifiers?.find(({ local }) => local.name === name)
      const forwarded = specifier?.imported.name

      if (stopAtAlias && specifier && specifier.local.start !== specifier.imported.start)
        return { location: location(module.file, specifier.local, path), file: module.file }

      if (statement.specifiers && !forwarded) continue

      const target = this.resolve(path, statement.source.value)
      const found = target
        ? this.exported(target, forwarded ?? name, space, seen, stopAtAlias)
        : undefined

      if (found) return found
    }

    return undefined
  }
}

function exportedName(
  statement: ast.Statement,
  name: string,
  space?: Space,
): ast.Identifier | undefined {
  if (!('exported' in statement) || !statement.exported) return undefined

  switch (statement.kind) {
    case 'VariableDeclaration':
      return !space || space === 'value'
        ? statement.names.find((id) => id.name === name)
        : undefined

    case 'InterfaceDeclaration':
    case 'TypeAliasDeclaration':
      return (!space || space === 'type') && statement.name.name === name
        ? statement.name
        : undefined

    case 'DecoratorDeclaration':
      return (!space || space === 'decorator') && statement.name.name === name
        ? statement.name
        : undefined

    case 'ClassDeclaration':
      return space !== 'decorator' && statement.name.name === name ? statement.name : undefined

    case 'FuncDeclaration':
    case 'ComponentDeclaration':
      return (!space || space === 'value') && statement.name.name === name
        ? statement.name
        : undefined

    default:
      return undefined
  }
}
