import type * as ast from '../ast.ts'
import type { CheckOptions, CheckResult, CompilerDecorator } from './context.ts'
import type { SymbolReference } from './navigation.ts'
import { componentTarget, functionTarget } from './compiler-api.ts'
import { typeToString } from './types.ts'

// The checker erases compiler imports and decorator uses after expansion. Keep their source
// bindings for the editor, including aliases of decorators exported by another module.
export function extensionEditor(
  program: ast.Program,
  options: CheckOptions,
  extensions: Map<string, CompilerDecorator>,
  checked: CheckResult,
) {
  const declarations = new Map<string, ast.Identifier>()
  const symbols: SymbolReference[] = []
  const offset = options.navigationAt

  for (const statement of program.body) {
    if (statement.kind === 'DecoratorDeclaration' && statement.comptime)
      declarations.set(statement.name.name, statement.name)
    if (statement.kind === 'ImportDeclaration') {
      for (const { local } of statement.namedImports)
        if (extensions.has(local.name)) declarations.set(local.name, local)
    }
  }

  function record(name: ast.Identifier, declaration: ast.Identifier): void {
    const extension = extensions.get(declaration.name)

    if (!extension) return
    if (options.navigationAll) symbols.push({ name, declaration, space: 'decorator' })
    if (offset === undefined || offset < name.start || offset > name.end) return

    const params = extension.node.params.map(
      (param, i) =>
        param.name.name + ' ' + typeToString(extension.signature.params[i] ?? { kind: 'unknown' }),
    )

    checked.symbol = {
      name,
      space: 'decorator',
      detail: 'comptime dec ' + declaration.name + '(' + params.join(', ') + ')',
      ...(name !== declaration && { declaration }),
    }
  }

  for (const declaration of declarations.values()) record(declaration, declaration)
  for (const statement of program.body) {
    if (statement.kind !== 'ComponentDeclaration' && statement.kind !== 'FuncDeclaration') continue

    const uses = statement.decorators ?? []
    const target = statement.kind === 'ComponentDeclaration' ? componentTarget : functionTarget

    for (const { name } of uses) {
      const declaration = declarations.get(name.name)

      if (declaration) record(name, declaration)
      if (name.name !== options.completion) continue

      const items = checked.completion?.context === 'decorator' ? checked.completion.items : []

      for (const [key, extension] of extensions) {
        if (extension.signature.params[0] !== target || uses.some((use) => use.name.name === key))
          continue
        items.push({ name: key, kind: 'function', detail: 'comptime dec' })
      }

      checked.completion = { context: 'decorator', items }
    }
  }

  return (result: CheckResult) => {
    if (checked.symbol && !result.symbol) result.symbol = checked.symbol
    if (checked.completion && !result.completion) result.completion = checked.completion
    if (!options.navigationAll) return

    const references = new Map(result.references?.map((ref) => [ref.name.start, ref]))

    for (const ref of checked.references ?? []) {
      if (!references.has(ref.name.start)) references.set(ref.name.start, ref)
    }

    for (const ref of symbols) references.set(ref.name.start, ref)
    result.references = [...references.values()]
  }
}
