import { Scene } from 'three'
import { expect, it } from 'vitest'
import { createWorld } from '../site/examples/js/map-editor/world.js'
import { actors } from '../site/src/map-editor/actors.js'
import { models } from '../site/src/map-editor/models.js'
import { positionY } from '../site/src/map-editor/terrain.js'

it('repositions every building when the island size changes', () => {
  const scene = new Scene()
  const assets = models()
  const renderer = actors(scene, assets, { matches: true })

  try {
    for (const size of [128, 256, 128]) {
      const world = createWorld(size, 256)

      renderer.update(world, 0, true, 50, true)

      const buildings = scene.children.filter((model) => model.userData.home !== undefined)
      const positions = new Map(
        buildings.map((model) => [model.userData.home, model.position.toArray()]),
      )

      expect(buildings).toHaveLength(world.homes.length)
      for (const { id, pos } of world.homes) {
        expect(positions.get(id), `building ${id} on the ${size}-cell island`).toEqual([
          (pos % size) + 0.5,
          positionY(world, pos),
          Math.floor(pos / size) + 0.5,
        ])
      }
    }
  } finally {
    renderer.dispose()
    assets.dispose()
  }
})
