import { $$classOf, $$dataClass } from './classes.js'

// Keep the native error categories available through instanceof, and register the prototypes
// so Rook can restore them when structured cloning drops them at a worker boundary.
export const $$rookError = class RookError extends Error {
  static [Symbol.hasInstance](error) {
    return (
      super[Symbol.hasInstance](error) ||
      (this === $$rookError && error instanceof Error && runtimeErrors.has($$classOf(error)))
    )
  }
}

export const $$rookTypeError = class RookTypeError extends TypeError {}
export const $$rookRangeError = class RookRangeError extends RangeError {}

const runtimeErrors = new Set()

for (const [name, error] of [
  ['RookError', $$rookError],
  ['RookTypeError', $$rookTypeError],
  ['RookRangeError', $$rookRangeError],
]) {
  const id = 'rooklang/runtime.' + name

  Object.defineProperty(error.prototype, 'name', {
    value: name,
    writable: true,
    configurable: true,
  })
  $$dataClass(error, id)
  runtimeErrors.add(id)
}
