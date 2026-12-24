import { expect, it, vi } from 'vitest'

const runtime = '../src/runtime/index.js'

type Channel = { $$chan: string }

const channels = (await import(runtime)) as {
  $$chan(size: number, zero: number): Channel
  $$send(channel: Channel, value: unknown): Promise<void>
  $$receive(channel: Channel, ok?: boolean): Promise<unknown>
  $$close(channel: Channel): void
  $$selectPlan(plan: string, args: unknown[], fallback: boolean): Promise<unknown[]>
  $$select(cases: { channel: Channel }[], fallback: boolean): Promise<unknown[]>
  $$selectReceives(
    a: Channel,
    az: number,
    b: Channel,
    bz: number,
    fallback: boolean,
  ): Promise<unknown[]>
}

function pair() {
  const a = channels.$$chan(1, 0)
  const b = channels.$$chan(1, 0)

  return { a, b, select: () => channels.$$selectReceives(a, 0, b, 0, true) }
}

it('keeps occupancy separate from the value and shares the buffer with cloned handles', async () => {
  const { a, select } = pair()

  await channels.$$send(structuredClone(a), undefined)
  expect(await select()).toEqual([0, undefined, true])
  expect(await select()).toEqual([-1])
  await channels.$$send(a, 42)
  channels.$$close(a)
  expect(await select()).toEqual([0, 42, true])
  expect(await select()).toEqual([0, 0, false])
  await expect(channels.$$send(a, 3)).rejects.toThrow('closed')
})

it('refills a slot from an older blocked sender when select consumes its value', async () => {
  const { a, select } = pair()

  await channels.$$send(a, 1)

  const sent = channels.$$send(a, 2)

  expect(await select()).toEqual([0, 1, true])
  await sent
  expect(await channels.$$receive(a, true)).toEqual([2, true])
})

it('draws only to break ties and consumes exactly one message', async () => {
  const { a, b, select } = pair()

  await channels.$$send(a, 1)
  await channels.$$send(b, 2)

  const random = vi.spyOn(Math, 'random').mockReturnValue(0.9)

  try {
    expect(await select()).toEqual([1, 2, true])
    expect(await select()).toEqual([0, 1, true])
    expect(random).toHaveBeenCalledTimes(1)
  } finally {
    random.mockRestore()
  }
})

it('commits immediately but preserves the select continuation order', async () => {
  const { a, select } = pair()
  const order: string[] = []

  await channels.$$send(a, 1)

  const result = select().then(() => order.push('selected'))
  const next = Promise.resolve().then(() => order.push('next'))

  await Promise.all([result, next])
  expect(order).toEqual(['selected', 'next'])
})

it('yields once for ready sends, receives, closed channels and default', async () => {
  const { a, b, select } = pair()
  const ready = async (result: Promise<unknown[]>, expected: unknown[]) => {
    const order: unknown[] = []

    queueMicrotask(() => order.push('before'))

    const done = result.then((value) => order.push(value))

    queueMicrotask(() => order.push('after'))
    await done
    expect(order).toEqual(['before', expected, 'after'])
  }

  await ready(select(), [-1])
  await ready(channels.$$selectPlan('s', [a, 42], false), [0])
  await ready(channels.$$select([{ channel: a }], false), [0, 42, true])
  await ready(channels.$$selectPlan('rrr', [a, 0, b, 0, null, 0], true), [-1])
  channels.$$close(b)
  await ready(select(), [1, 0, false])
  await expect(channels.$$selectPlan('s', [b, 1], false)).rejects.toThrow('closed')
})

it('still waits when no case is ready and there is no default', async () => {
  const { a, b } = pair()
  let finished = false
  const result = channels.$$selectReceives(a, 0, b, 0, false).then((value) => {
    finished = true

    return value
  })

  await Promise.resolve()
  expect(finished).toBe(false)
  await channels.$$send(b, 5)
  expect(await result).toEqual([1, 5, true])
  await channels.$$send(a, 7)
  expect(await channels.$$receive(a)).toBe(7)
})
