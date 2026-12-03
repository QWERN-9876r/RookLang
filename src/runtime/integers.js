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
