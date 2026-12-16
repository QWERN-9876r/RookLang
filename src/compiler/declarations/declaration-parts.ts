import type * as ast from '../ast.ts'
import type { FunctionType, Type } from '../checker/types.ts'
import { JS_RESERVED } from '../codegen/syntax.ts'
import { tsType } from './ts-types.ts'

export function parameters(params: readonly ast.Parameter[], type: FunctionType): string {
  const list = type.params.map((param, i) => {
    const name = params[i] ? jsName(params[i].name.name) : `arg${i + 1}`

    return `${name}${i < type.required ? '' : '?'}: ${tsType(param)}`
  })

  return `(${list.join(', ')})`
}

/** `get area(): number;` or `set area(v: number);`; a private one, as TypeScript writes it, untyped. */
export function accessor(
  node: ast.MethodDeclaration,
  modifiers: string,
  type: Type | undefined,
): string {
  const head = `${modifiers}${node.accessor} ${node.name.name}`
  const param = jsName(node.params[0]?.name.name ?? 'value')

  if (node.visibility === 'private' || !type) {
    return node.accessor === 'get' ? `${head}();` : `${head}(${param});`
  }

  return node.accessor === 'get'
    ? `${head}(): ${tsType(type)};`
    : `${head}(${param}: ${tsType(type)});`
}

/** `Base` or `events.EventEmitter` in `extends`; other expressions cannot be written in types. */
export function expressionName(node: ast.Expression): string | null {
  if (node.kind === 'Identifier') return node.name
  if (node.kind === 'MemberExpression') {
    const object = expressionName(node.object)

    return object && `${object}.${node.property.name}`
  }

  return null
}

/** Names that are reserved in JS get `$`, as in the generated code. */
export function jsName(name: string): string {
  return JS_RESERVED.has(name) ? `${name}$` : name
}
