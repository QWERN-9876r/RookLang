import type * as ast from '../ast.ts'
import { compilerExports } from './compiler-api.ts'
import { CheckerBase } from './base.ts'
import type { DecoratorInfo, ModuleExports } from './context.ts'
import { GLOBAL_TYPES } from './builtins.ts'
import { PROMISE } from './promise.ts'
import { SERVER_MODULE, serverExports } from './server.ts'
import { ANY, OPAQUE, LazyMap, memberNames, UNKNOWN, type Member, type Type } from './types.ts'

// Imports: the names of other modules, typed by their exports (`importModule` for `.rk` modules,
// `importDeclarations` for the rest), or untyped when nothing is known about them.

export abstract class ImportChecker extends CheckerBase {
  /** `export { Rows } from "./rows.rk"`: what this module exports of another, by name here. */
  protected readonly reexported: ModuleExports = {
    values: new Map(),
    types: new Map(),
    decorators: new Map(),
    components: new Map(),
    shared: new Set(),
  }

  private readonly rookImports = new Set<ast.StringLiteral>()
  private readonly failedImports = new Set<ast.StringLiteral>()

  /** The exports of the module that an import or an `export ... from` names. */
  private exportsOf(source: ast.StringLiteral): ModuleExports | null {
    const specifier = source.value

    if (specifier === 'rooklang/compiler') return compilerExports()
    if (specifier === SERVER_MODULE) {
      const http = this.options.importDeclarations?.('node:http')
      const types = http && 'exports' in http ? http.exports.types : null

      return serverExports({
        request: this.libraryType('Request'),
        response: this.libraryType('Response'),
        promise: this.options.library?.type('Promise') ?? PROMISE,
        incoming: types?.get('IncomingMessage') ?? OPAQUE,
        server: types?.get('Server') ?? OPAQUE,
      })
    }

    const rook = this.options.importModule?.(specifier)
    const result =
      rook ?? (specifier.endsWith('.rk') ? undefined : this.options.importDeclarations?.(specifier))

    if (rook) this.rookImports.add(source)

    if (result && 'error' in result) {
      this.failedImports.add(source)
      this.error(result.error, source)
    }

    return result && 'exports' in result ? result.exports : null
  }

  /** A type of the library, with the browser checker's fallback when it has no lib.dom. */
  private libraryType(name: string): Type {
    return this.options.library?.type(name) ?? GLOBAL_TYPES.get(name) ?? OPAQUE
  }

  /**
   * `export { Row, Rows } from "./rows.rk"`: the names go into the exports of this module, with
   * what a component or a decorator brings. Without types of the module, nothing is known of them.
   */
  protected declareExportFrom(node: ast.ExportFromDeclaration): void {
    const exports = this.exportsOf(node.source)

    if (!exports) return

    const specifiers =
      node.specifiers ??
      [
        ...new Set([
          ...exports.values.keys(),
          ...exports.types.keys(),
          ...(exports.comptimeDecorators?.keys() ?? []),
          ...(exports.decorators?.keys() ?? []),
          ...(exports.components?.keys() ?? []),
        ]),
      ].map((name): ast.ImportSpecifier => {
        const id: ast.Identifier = { kind: 'Identifier', name, start: node.start, end: node.start }

        return {
          kind: 'ImportSpecifier',
          imported: id,
          local: id,
          start: node.start,
          end: node.start,
        }
      })
    const into = this.reexported

    for (const { imported, local } of specifiers) {
      const name = imported.name
      const value = exports.values.get(name)
      const type = exports.types.get(name)
      const decorator = exports.decorators?.get(name)
      const component = exports.components?.get(name)

      const extension = exports.comptimeDecorators?.get(name)

      if (extension) {
        into.comptimeDecorators ??= new Map()
        into.comptimeDecorators.set(local.name, extension)
      }

      if ([value, type, decorator, component, extension].every((each) => each === undefined)) {
        this.error(`"${name}" is not exported by "${node.source.value}"`, imported)
        continue
      }

      // Their code and the hidden names it uses keep the name they have in their module.
      if ((decorator || component) && local.name !== name) {
        this.error(
          `renaming ${component ? 'components' : 'decorators'} is not supported yet: export { ${name} }`,
          local,
        )
        continue
      }

      if (value !== undefined) into.values.set(local.name, value)
      if (type !== undefined) into.types.set(local.name, type)
      if (decorator) into.decorators!.set(name, decorator)
      if (component) into.components!.set(name, component)
      if (exports.shared?.has(name)) into.shared!.add(local.name)
    }
  }

  protected declareImport(node: ast.ImportDeclaration): void {
    const specifier = node.source.value
    const exports = this.exportsOf(node.source)
    const isRook = this.rookImports.has(node.source)

    if (node.defaultImport && exports && !isRook) {
      // `import fs from "node:fs"`: the default export of a module with types.
      const value = exports.values.get('default')
      const type = exports.types.get('default')

      if (value === undefined && type === undefined) {
        this.error(`"${specifier}" has no default export`, node.defaultImport)
      }

      this.declareValue(node.defaultImport, 'import', value ?? UNKNOWN)
      if (type !== undefined) this.declareType(node.defaultImport, type)
    } else if (node.defaultImport) {
      if (exports) {
        this.error('Rook modules have no default export: use import { ... }', node.defaultImport)
      }

      this.declareValue(node.defaultImport, 'import', exports ? UNKNOWN : ANY)
      this.scope.types.set(node.defaultImport.name, ANY)
    }

    if (node.namespaceImport) {
      const values = exports?.values
      const members = new LazyMap<Member>(
        () => (values ? memberNames(values) : []),
        (name) => {
          const type = values?.get(name)

          return type && { type, method: false, visibility: 'public', owner: null }
        },
      )
      const type: Type = exports ? { kind: 'object', name: specifier, members, call: null } : ANY

      this.declareValue(node.namespaceImport, 'import', type)
    }

    for (const specifierNode of node.namedImports) {
      const name = specifierNode.imported.name

      if (!exports) {
        const binding = this.declareValue(specifierNode.local, 'import', ANY)

        binding.failedImport = this.failedImports.has(node.source)
        binding.importSource = node.source
        this.scope.types.set(specifierNode.local.name, ANY)
        continue
      }

      const value = exports.values.get(name)
      const type = exports.types.get(name)
      const decorator = exports.decorators?.get(name)
      const component = exports.components?.get(name)
      const found = [value, type, decorator, component].some((each) => each !== undefined)

      if (!found) {
        this.error(`"${name}" is not exported by "${specifier}"`, specifierNode.imported)
        this.declareValue(specifierNode.local, 'import', ANY).failedImport = true
      }

      if (value !== undefined) {
        const binding = this.declareValue(specifierNode.local, 'import', value)

        binding.importSource = node.source
        if (exports.shared?.has(name)) binding.shared = specifier
      }

      if (type !== undefined) this.declareType(specifierNode.local, type)
      if (decorator !== undefined) this.importDecorator(specifierNode, decorator)
      if (component !== undefined) {
        this.declareValue(specifierNode.local, 'component', UNKNOWN).component = component
      }
    }
  }

  /** `import { visible } from "./visible.rk"`: decorators have a namespace of their own. */
  private importDecorator(node: ast.ImportSpecifier, info: DecoratorInfo): void {
    const { imported, local } = node

    // After the error the decorator keeps its name, so its uses are not reported again.
    if (local.name !== imported.name) {
      this.error(`renaming decorators is not supported yet: import { ${imported.name} }`, local)
    }

    if (this.decorators.has(imported.name)) {
      this.error(`the decorator @${imported.name} is already declared`, local)
    } else {
      this.decorators.set(imported.name, info)
      this.importedDecorators.add(info)
    }
  }
}
