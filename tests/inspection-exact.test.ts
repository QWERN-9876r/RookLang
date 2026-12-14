import { expect, it, vi } from 'vitest'

it('keeps large exact shared-record allocations and writes within the transport budget', async () => {
  const descriptor = Symbol.for('rook.inspector.v1')
  const runtime = new URL('../src/runtime/development/inspection.js', import.meta.url)
  const page = {}

  vi.stubGlobal('document', {})
  vi.stubGlobal('self', page)
  vi.stubGlobal('top', page)
  try {
    const { $$inspectionEvent } = (await import(/* @vite-ignore */ runtime.href)) as {
      $$inspectionEvent: (kind: string, id: string, data: object) => void
    }
    const bridge = Reflect.get(globalThis, descriptor) as {
      start(id: string, options: object): void
      stop(id: string): { events: unknown[]; stopped: string }
    }

    const valuesRuntime = new URL(
      '../src/runtime/development/inspection-values.js',
      import.meta.url,
    )
    const { $$captureData } = (await import(/* @vite-ignore */ valuesRuntime.href)) as {
      $$captureData: (read: () => unknown) => { limit?: boolean; truncated?: boolean }
    }
    const description = 'Catalog metadata'.repeat(65536)

    bridge.start('large-exact', { values: true, compact: true })
    for (const id of ['struct:a', 'struct:b', 'struct:c', 'struct:d']) {
      const capture = $$captureData(() => ({ description, revision: 0 }))

      expect(capture).toMatchObject({ limit: false, truncated: false })
      $$inspectionEvent('structure allocated', id, { category: 'structure', ...capture })
    }

    $$inspectionEvent('structure updated', 'struct:b', { valuePath: ['revision'], value: 1 })

    const large = bridge.stop('large-exact')

    expect(large.stopped).toBe('')
    expect(JSON.stringify(large).match(/Catalog metadata/g)).toHaveLength(65536)
    expect(large.events.at(-1)).toMatchObject({ data: { value: 1, valuePath: ['revision'] } })
  } finally {
    Reflect.deleteProperty(globalThis, descriptor)
    vi.unstubAllGlobals()
  }
})
