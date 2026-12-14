import { expect, it } from 'vitest'
import { rookModule } from './chrome-rook-module.ts'

type Tile = { x: number; y: number; width: number; height: number }

const tolerance = 1e-10
const { layoutMemory } = await rookModule<{ layoutMemory: (model: object) => Tile[] }>('treemap')

function layout(capacityMiB: number, structuresKiB: number[]) {
  const capacity = Math.round(capacityMiB * 1024 ** 2)
  const blocks = [...structuresKiB, ...Array<number>(8).fill(17)].map((size, index) => ({
    bytes: Math.round(size * 1024),
    group: index < structuresKiB.length ? 'structure' : 'bookkeeping',
  }))
  const model = { capacity, buffers: [{ blocks }] }
  const tiles = layoutMemory(model)

  expect(tiles).toHaveLength(blocks.length)
  expect(layoutMemory(model)).toEqual(tiles)
  for (const [index, tile] of tiles.entries()) {
    expect(tile.x + tile.width).toBeLessThanOrEqual(1 + tolerance)
    for (const other of tiles.slice(index + 1)) {
      const overlapX =
        Math.min(tile.x + tile.width, other.x + other.width) - Math.max(tile.x, other.x)
      const overlapY =
        Math.min(tile.y + tile.height, other.y + other.height) - Math.max(tile.y, other.y)

      expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(tolerance)
    }
  }

  return tiles
}

function expectPosition(tile: Tile | undefined, x: number, y: number) {
  expect(tile?.x).toBeCloseTo(x, 12)
  expect(tile?.y).toBeCloseTo(y, 12)
}

it('uses the narrower edges beneath a wider top tile', () => {
  const tiles = layout(2.1, [145.5, 129.6, ...Array<number>(6).fill(128.4)])
  const top = tiles[0]!
  const middle = tiles[1]!
  const lower = tiles[2]!

  expectPosition(tiles[4], lower.width, lower.y)
  expectPosition(tiles[6], middle.width, middle.y)
  expectPosition(tiles[7], top.width, 0)
})

it('fills the space next to a lower step before extending the neighboring column', () => {
  const tiles = layout(4.1, [513.6, 513.6, 291.1, 259.2, ...Array<number>(4).fill(128.4)])
  const step = tiles[2]!

  expectPosition(tiles[3], step.width, step.y)
})

it('fills both slots under the 1 MiB Map editor block', () => {
  const tiles = layout(8, [1024, ...Array<number>(7).fill(512.4)])
  const first = tiles[1]!
  const second = tiles[2]!

  expectPosition(tiles[3], first.width, first.y)
  expectPosition(tiles[4], second.width, second.y)
})
