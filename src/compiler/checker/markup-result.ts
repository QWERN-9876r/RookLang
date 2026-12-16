import {
  isAssignable,
  isNullable,
  nonNull,
  nullable,
  NULL,
  typesEqual,
  type Type,
} from './types.ts'

/** The common node type of a component's returns, with null preserved for its wrappers. */
export function markupResult(types: readonly Type[], dom: { node: Type; element: Type }): Type {
  const present = types.filter((type) => type.kind !== 'null').map(nonNull)
  const [first] = present

  if (types.length === 0) return dom.node
  if (!first) return NULL

  const result = present.every((type) => typesEqual(type, first))
    ? first
    : present.every((type) => isAssignable(type, dom.element))
      ? dom.element
      : dom.node

  return types.some(isNullable) ? nullable(result) : result
}
