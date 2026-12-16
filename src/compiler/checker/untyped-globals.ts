import { OPAQUE, type Type } from './types.ts'

// JS globals the compiler can find even when the playground does not have TypeScript library files.
// With TypeScript's lib files (in Node) the library types them; the browser compiler of the
// playground has only these names.

export const UNTYPED_GLOBALS: readonly string[] = [
  'Bun',
  'Deno',
  'Object',
  'Array',
  'Date',
  'RegExp',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Promise',
  'Symbol',
  'Reflect',
  'Proxy',
  'Intl',
  'globalThis',
  'process',
  'Buffer',
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  // Streams, and what makes them: chan(stream) and stream(ch) work with them.
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'TextEncoderStream',
  'TextDecoderStream',
  'Blob',
  'fetch',
  'structuredClone',
  'queueMicrotask',
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'crypto',
  'performance',
]

// Classes that are names of types too, `any` in both: `new AbortController()` and
// `signal AbortSignal`, `request Request` of a server. TypeScript's lib files replace them as they
// replace the DOM.
export const UNTYPED_CLASSES: readonly string[] = ['AbortController', 'AbortSignal', 'ImageData']

// These host objects still use the playground's compatibility shims. Other known globals are
// unknown without library declarations and need an explicit type before use.
export const FALLBACK_GLOBALS: ReadonlySet<string> = new Set([
  'Object',
  'Array',
  'Date',
  'RegExp',
  'Map',
  'Set',
  'Promise',
  'process',
  'Buffer',
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'TextEncoderStream',
  'TextDecoderStream',
  'Blob',
  'fetch',
  'structuredClone',
  'queueMicrotask',
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'performance',
])

/** A recognized host value may have no declaration in this project. */
export function undeclaredGlobal(name: string): Type | undefined {
  return UNTYPED_GLOBALS.includes(name) ? OPAQUE : undefined
}
