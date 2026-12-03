import { $$mutexOwner } from './mutex.js'

const $$structPrototypes = Symbol.for('rook.struct.prototypes')

function $$knownStructs() {
  return (globalThis[$$structPrototypes] ??= new WeakSet())
}

export function $$structType(factory) {
  $$knownStructs().add(factory.prototype)

  return factory
}

export const $$plainStruct = { prototype: Object.prototype }

function structObject(value, copies) {
  if (value === null || typeof value !== 'object') return value
  if (copies.has(value)) return copies.get(value)

  if (Array.isArray(value)) {
    const items = new Array(value.length)

    copies.set(value, items)
    value.forEach((item, i) => (items[i] = structObject(item, copies)))

    return items
  }

  const shared = value[Symbol.for('rook.struct.sharedData')]

  if (shared) return shared()

  const prototype = Object.getPrototypeOf(value)

  if (prototype !== Object.prototype && prototype !== null && !$$knownStructs().has(prototype)) {
    return value
  }

  const result = {}

  copies.set(value, result)
  for (const [key, field] of Object.entries(value)) {
    if ($$mutexOwner(field)) continue
    Object.defineProperty(result, key, {
      value: structObject(field, copies),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  return result
}

export const $$struct = Object.freeze({
  toObject(value) {
    return structObject(value, new WeakMap())
  },
  toString(value) {
    const ancestors = []

    return JSON.stringify(structObject(value, new WeakMap()), function (_key, value) {
      if (typeof value === 'bigint') return `${value}n`
      if (value === null || typeof value !== 'object') return value

      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop()
      if (ancestors.includes(value)) return '[Circular]'
      ancestors.push(value)

      return value
    })
  },
})
