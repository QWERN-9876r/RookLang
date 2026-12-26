import { describe, expect, it } from 'vitest'
import { isPrerendering, whenActive } from '../site/src/layout/activation.ts'
import { prerenderTarget } from '../site/src/layout/prefetch-target.ts'

// The hidden page of Speculation Rules and the effects that wait until the reader opens it.

const here = 'https://rooklang.tech/'

function withDocument<T>(doc: object, run: () => T): T {
  const globals = globalThis as Record<string, unknown>
  const had = Object.prototype.hasOwnProperty.call(globals, 'document')
  const previous = globals.document

  Object.defineProperty(globals, 'document', { value: doc, configurable: true, writable: true })

  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globals, 'document', { value: previous, configurable: true })
    else delete globals.document
  }
}

class FakeDocument {
  prerendering: boolean
  readonly listeners = new Map<string, Set<() => void>>()

  constructor(prerendering: boolean) {
    this.prerendering = prerendering
  }

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set()

    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  show(): void {
    this.prerendering = false
    for (const listener of [...(this.listeners.get('prerenderingchange') ?? [])]) listener()
  }
}

describe('speculative prerender targets', () => {
  it('keeps the hash so that the click activates the prerendered page', () => {
    expect(prerenderTarget('/docs/channels/#example', here)).toBe(
      'https://rooklang.tech/docs/channels/#example',
    )
    expect(prerenderTarget('/docs/', here)).toBe('https://rooklang.tech/docs/')
    expect(prerenderTarget('/#features', here)).toBeNull()
    expect(prerenderTarget('/llms.txt#readme', here)).toBeNull()
    expect(prerenderTarget('https://github.com/QWERN-9876r/RookLang#readme', here)).toBeNull()
  })
})

describe('effects on a prerendered page', () => {
  it('runs at once on an ordinary page', () => {
    const doc = new FakeDocument(false)
    let runs = 0

    withDocument(doc, () => {
      expect(isPrerendering()).toBe(false)

      const stop = whenActive(() => {
        runs++
      })

      expect(runs).toBe(1)
      stop()
      expect(runs).toBe(1)
    })
  })

  it('waits until the hidden page is opened', () => {
    const doc = new FakeDocument(true)
    let runs = 0

    withDocument(doc, () => {
      expect(isPrerendering()).toBe(true)

      const stop = whenActive(() => {
        runs++
      })

      expect(runs).toBe(0)
      doc.prerendering = false
      doc.show()
      expect(runs).toBe(1)
      expect(doc.listeners.get('prerenderingchange')?.size).toBe(0)
      doc.show()
      expect(runs).toBe(1)
      stop()
    })
  })

  it('can stop waiting before the page is opened', () => {
    const doc = new FakeDocument(true)
    let runs = 0

    withDocument(doc, () => {
      const stop = whenActive(() => {
        runs++
      })

      stop()
      stop()
      doc.show()
      expect(runs).toBe(0)
    })
  })
})
