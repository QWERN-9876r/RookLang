// A one-slot async mailbox. These workloads never send into a full slot or read an empty one.
class Mailbox {
  value

  async send(value) {
    this.value = value
  }

  async receive() {
    const value = this.value

    this.value = undefined

    return value
  }
}

export async function channels(count) {
  const pipe = new Mailbox()
  let total = 0

  for (let i = 0; i < count; i++) {
    await pipe.send(i)
    total += await pipe.receive()
  }

  return total
}

export async function selectReady(count) {
  const left = new Mailbox()
  const right = new Mailbox()
  let total = 0

  for (let i = 0; i < count; i++) {
    await (i % 2 === 0 ? left : right).send(i)
    total += await (left.value === undefined ? right : left).receive()
  }

  return total
}

// Reuse real workers between calls, as the Rook runtime does.
const workers = []

function dispatch(index, data) {
  const worker = (workers[index] ??= new globalThis.Worker('/worker.js', { type: 'module' }))

  return new Promise((resolve, reject) => {
    worker.onmessage = (event) => resolve(event.data)
    worker.onerror = reject
    worker.postMessage(data)
  })
}

export async function goroutines(count) {
  let total = 0

  for (let i = 0; i < count; i++) {
    total += await dispatch(0, { from: i * 20000, to: (i + 1) * 20000 })
  }

  return total
}

export async function parallel(count) {
  const pixels = new Uint8Array(new SharedArrayBuffer(count))
  const workers = Math.min(globalThis.navigator.hardwareConcurrency, count)
  const parts = Math.min(workers * 4, count)

  await Promise.all(
    Array.from({ length: workers }, async (_, index) => {
      for (let part = index; part < parts; part += workers) {
        await dispatch(index, {
          from: Math.floor((count * part) / parts),
          to: Math.floor((count * (part + 1)) / parts),
          pixels,
        })
      }
    }),
  )

  return pixels.reduce((sum, value) => sum + value, 0)
}

export function markup(count) {
  const button = globalThis.document.createElement('button')
  const text = globalThis.document.createTextNode('0')
  let value = 0

  button.append(text)
  button.addEventListener('click', () => {
    text.data = String(++value)
  })
  globalThis.document.body.append(button)
  for (let i = 0; i < count; i++) button.click()

  const result = Number(button.textContent)

  button.remove()

  return result
}
