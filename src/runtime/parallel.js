import { $$rookError } from './errors.js'
import { $$transfer } from './threads.js'

// `go for`: the array is split into parts, each part runs as a goroutine of `go` of the module, and
// the loop waits for all of them. The pool gives a part to the first worker that is free, so with
// several parts per processor the workers end at about the same time, also when some elements take
// longer than others or some processors are slower. The names that the body uses are copied with
// each part: if one of them is an object, which may be large, there is one part per processor. A
// typed array on a SharedArrayBuffer is shared with the workers, which write into it; other parts
// are copies, moved to the workers and back into the array.
export async function $$goFor(go, name, items, ...captured) {
  const partsPerProcessor = 4
  const processors = globalThis.navigator?.hardwareConcurrency ?? 4
  const small = captured.every((value) => typeof value !== 'object' || value === null)
  const count = Math.min(small ? processors * partsPerProcessor : processors, items.length)
  const shared =
    typeof SharedArrayBuffer === 'function' && items.buffer instanceof SharedArrayBuffer
  const parts = []

  for (let k = 0; k < count; k++) {
    const from = Math.floor((items.length * k) / count)
    const to = Math.floor((items.length * (k + 1)) / count)
    const part = shared ? items.subarray(from, to) : items.slice(from, to)

    if (ArrayBuffer.isView(part) && !shared) $$transfer(part)
    parts.push(
      go(name, [part, from, ...captured]).then((written) => {
        if (written === undefined || shared) return
        if (ArrayBuffer.isView(items)) items.set(written, from)
        else for (let i = 0; i < written.length; i++) items[from + i] = written[i]
      }),
    )
  }

  await Promise.all(parts)
}

// `make(T[], n, shared)`: the memory of a typed array that the workers of `go for` write into,
// without copies. A page has SharedArrayBuffer only with cross-origin isolation.
export function $$shared(bytes) {
  if (typeof SharedArrayBuffer !== 'function') {
    throw new $$rookError(
      'make(..., shared) needs SharedArrayBuffer, which a page has only with cross-origin isolation: the headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp',
    )
  }

  return new SharedArrayBuffer(bytes)
}
