import { $$rookRangeError } from './errors.js'

export function $$integerFits(value, type) {
  return (
    Number.isSafeInteger(value) &&
    (type !== 'int32' || (value >= -2147483648 && value <= 2147483647))
  )
}

export function $$checkInteger(value, type) {
  if (!$$integerFits(value, type))
    throw new $$rookRangeError(`value is outside the range of ${type}`)

  return value
}

// JS evaluates the receiver and key once, reads before the RHS (which may await),
// and returns the old value for postfix updates. Validate before invoking a setter.
export function $$integerTarget(object, key, type) {
  return {
    get value() {
      return object[key]
    },
    set value(next) {
      object[key] = $$checkInteger(next, type)
    },
  }
}
