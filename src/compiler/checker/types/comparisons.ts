import { isAssignable } from './relations.ts'
import { nonNull, union } from './constructors.ts'
import type { Type } from './model.ts'

/** Whether values of these types can be compared with `==`. */
export function isComparable(a: Type, b: Type): boolean {
  if (a.kind === 'null' || b.kind === 'null') return true

  const x = nonNull(a)
  const y = nonNull(b)

  if (x.kind === 'union') return x.types.some((type) => isComparable(type, y))
  if (y.kind === 'union') return y.types.some((type) => isComparable(x, type))

  return isAssignable(x, y) || isAssignable(y, x)
}

/** A type that both can be used as, e.g. for array elements: one of them, or their union. */
export function commonType(a: Type, b: Type): Type {
  if (isAssignable(b, a)) return a.kind === 'never' ? b : a
  if (isAssignable(a, b)) return b

  return union([a, b])
}
