import { BRIDGE, FOREST, ROAD, height } from '../../examples/js/map-editor/world.js'

export function overview(host) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  const noop = () => {}

  canvas.className = 'island-overview'
  host.prepend(canvas)

  return {
    available: false,
    update(world, change) {
      if (!context || (change && !change.length)) return

      const scale = 3

      canvas.width = canvas.height = world.size * scale

      for (const [index, cell] of world.cells.entries()) {
        const elevation = height(cell)

        context.fillStyle =
          cell & BRIDGE
            ? '#9c6945'
            : cell & ROAD
              ? '#b79861'
              : elevation <= 0
                ? '#25565d'
                : elevation === 1
                  ? '#c1ab79'
                  : cell & FOREST
                    ? '#4e7954'
                    : elevation > 7
                      ? '#a59b87'
                      : '#78995a'
        context.fillRect(
          (index % world.size) * scale,
          Math.floor(index / world.size) * scale,
          scale,
          scale,
        )
      }

      for (const home of world.homes) {
        context.fillStyle = ['#b26851', '#96b8c2', '#dab07a', '#b5b1a2'][home.type]
        context.fillRect(
          (home.pos % world.size) * scale - 2,
          Math.floor(home.pos / world.size) * scale - 2,
          7,
          7,
        )
      }
    },
    preview: noop,
    select: noop,
    zoom: noop,
    pan: noop,
    frame: noop,
    setRegions: noop,
    draw: noop,
    hit: () => null,
    dispose: () => canvas.remove(),
  }
}
