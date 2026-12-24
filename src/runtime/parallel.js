import { $$rookError } from './errors.js'
import { $$transfer, $$primitive } from './threads.js'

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

  // Private pieces still transfer and write back at the original offsets.
  // Keep the generic path for custom views and object captures.
  if (
    count &&
    go.parts &&
    captured.every($$primitive) &&
    ArrayBuffer.isView(items) &&
    !items.buffer.growable &&
    !items.buffer.resizable &&
    !items.buffer.detached
  ) {
    const base = Object.getPrototypeOf(Uint8Array.prototype)
    const slice = shared ? 'subarray' : 'slice'

    if (
      Object.getPrototypeOf(Object.getPrototypeOf(items)) === base &&
      !Object.hasOwn(items, 'constructor') &&
      items[slice] === base[slice]
    ) {
      const submit = go.parts(name, 2 + captured.length, shared)

      if (submit) {
        await $$joinParts(submit, items, count, captured, shared)

        return
      }
    }
  }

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

// The caller of go for already sees writes to shared memory. Only send
// completion in that case, keeping transfer(x) itself unchanged.
export function $$transferPart(part) {
  if (
    typeof SharedArrayBuffer === 'function' &&
    ArrayBuffer.isView(part) &&
    part.buffer instanceof SharedArrayBuffer
  )
    return

  return $$transfer(part)
}

// Keep the write-back and Promise.all reaction turns. Shared pieces
// have no write-back, so only their final settlement needs both turns.
function $$joinParts(submit, items, count, captured, shared) {
  let pending = count

  return new Promise((resolve, reject) => {
    const defer = (callback) => globalThis.queueMicrotask(callback)
    const fail = (error) => {
      if (pending <= 0) return
      pending = 0
      defer(() => reject(error))
    }
    const join = {
      items: shared ? items : null,
      resolve(_value, n = 1) {
        pending -= n
        if (pending === 0) defer(() => defer(resolve))
      },
      write(written, from) {
        defer(() => {
          try {
            if (written !== undefined) items.set(written, from)
            if (--pending === 0) defer(resolve)
          } catch (error) {
            fail(error)
          }
        })
      },
      reject(error) {
        if (shared && pending > 0) {
          pending = 0
          defer(() => defer(() => reject(error)))
        } else if (!shared) defer(() => fail(error))
      },
    }

    const packets = submit.all ? [] : null

    for (let k = 0; k < count; k++) {
      const from = Math.floor((items.length * k) / count)
      const to = Math.floor((items.length * (k + 1)) / count)
      const part = shared ? items.subarray(from, to) : $$transfer(items.slice(from, to))

      const args = [part, from, ...captured]

      if (packets) packets.push(args)
      else submit(args, join)
    }

    if (packets) submit.all(packets, join)
  })
}
