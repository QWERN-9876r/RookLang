import * as THREE from 'three'
import { BRIDGE, FOREST, ROAD, hash, height, level } from '../../examples/js/map-editor/world.js'

const CHUNK = 16

export const SEA = 0.23
export const elevation = (cell) => (level(cell) > 0 ? 0.34 + level(cell) * 0.64 : SEA)

const ground = (h) => 0.34 + h * 0.64

function vertexHeight(world, x, z) {
  let total = 0
  let count = 0

  for (const row of [z - 1, z]) {
    for (const col of [x - 1, x]) {
      if (row < 0 || col < 0 || row >= world.size || col >= world.size) continue
      total += height(world.cells[row * world.size + col])
      count++
    }
  }

  return ground(total / count)
}

export function positionY(world, id) {
  const x = id % world.size
  const z = Math.floor(id / world.size)

  if (world.cells[id] & BRIDGE) return elevation(world.cells[id])

  return Math.max(
    SEA,
    (vertexHeight(world, x, z) +
      vertexHeight(world, x + 1, z) +
      vertexHeight(world, x, z + 1) +
      vertexHeight(world, x + 1, z + 1)) /
      4,
  )
}

function surface(h, random) {
  const sand = new THREE.Color(h <= 0 ? '#3d8e86' : '#ddbb7d')
  const meadow = new THREE.Color('#85a858')
  const high = new THREE.Color('#92908a')
  const color = sand.lerp(meadow, THREE.MathUtils.smoothstep(h, 0.2, 2.4))

  return color.lerp(high, THREE.MathUtils.smoothstep(h, 4, 12)).multiplyScalar(0.94 + random * 0.13)
}

function geometry(vertices, colors = null) {
  const geo = new THREE.BufferGeometry()

  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  if (colors) geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.computeVertexNormals()

  return geo
}

function patchGeometry(world, startX, startZ) {
  const vertices = []
  const colors = []
  const roads = []
  const trees = []
  const rocks = []
  const bridges = []

  for (let z = startZ; z < startZ + CHUNK; z++) {
    for (let x = startX; x < startX + CHUNK; x++) {
      const id = z * world.size + x
      const cell = world.cells[id]
      const h = height(cell)
      const variant = hash(x, z, world.seed)
      const y = [
        vertexHeight(world, x, z),
        vertexHeight(world, x, z + 1),
        vertexHeight(world, x + 1, z + 1),
        vertexHeight(world, x + 1, z),
      ]
      const points = [
        [x, y[0], z],
        [x, y[1], z + 1],
        [x + 1, y[2], z + 1],
        [x + 1, y[3], z],
      ]

      for (const index of [0, 1, 2, 0, 2, 3]) {
        vertices.push(...points[index])

        const color = surface((points[index][1] - 0.34) / 0.64, variant)

        colors.push(color.r, color.g, color.b)
      }

      // Light sampling keeps groves readable as groups when the entire island is visible.
      const middle = y.reduce((sum, item) => sum + item, 0) / 4

      if (cell & FOREST && (variant > 0.69 || (x + 3 * z) % 7 === 0))
        trees.push([x, middle, z, variant])
      if (h >= 6 && variant > 0.975) rocks.push([x, middle, z, variant])

      if (!(cell & (ROAD | BRIDGE))) continue
      if (cell & BRIDGE) {
        const north = world.cells[id - world.size] ?? 0
        const south = world.cells[id + world.size] ?? 0

        bridges.push([x, elevation(cell), z, Number(Boolean((north | south) & BRIDGE))])
        continue
      }

      const [a, b, c, d] = y
      const corner = (dx, dz) => {
        const left = THREE.MathUtils.lerp(a, b, dz)
        const right = THREE.MathUtils.lerp(d, c, dz)

        return [
          x + dx,
          Math.max(SEA + 0.018, THREE.MathUtils.lerp(left, right, dx) + 0.045),
          z + dz,
        ]
      }
      const quad = (lowX, lowZ, hiX, hiZ) =>
        roads.push(
          ...corner(lowX, lowZ),
          ...corner(lowX, hiZ),
          ...corner(hiX, hiZ),
          ...corner(lowX, lowZ),
          ...corner(hiX, hiZ),
          ...corner(hiX, lowZ),
        )
      const connected = (neighbor) => Boolean(world.cells[neighbor] & (ROAD | BRIDGE))

      quad(0.17, 0.17, 0.83, 0.83)
      if (x > 0 && connected(id - 1)) quad(0, 0.17, 0.17, 0.83)
      if (x + 1 < world.size && connected(id + 1)) quad(0.83, 0.17, 1, 0.83)
      if (connected(id - world.size)) quad(0.17, 0, 0.83, 0.17)
      if (connected(id + world.size)) quad(0.17, 0.83, 0.83, 1)
    }
  }

  return { land: geometry(vertices, colors), roads: geometry(roads), trees, rocks, bridges }
}

export function instance(geometry, material, positions, paint) {
  const mesh = new THREE.InstancedMesh(geometry, material, positions.length)
  const object = new THREE.Object3D()

  for (const [index, position] of positions.entries()) {
    paint(object, position, index, mesh)
    object.updateMatrix()
    mesh.setMatrixAt(index, object.matrix)
  }

  mesh.castShadow = true
  mesh.receiveShadow = true

  return mesh
}

export function terrain(scene, assets, quality) {
  const chunks = new Map()
  const terrainMaterial = assets.material({ vertexColors: true })
  const roadMaterial = assets.material({ color: '#b99763' })
  const group = new THREE.Group()

  scene.add(group)

  function remove(key) {
    const patch = chunks.get(key)

    if (!patch) return
    group.remove(patch)
    for (const child of patch.children) {
      if (child.isInstancedMesh) child.dispose()
      else child.geometry.dispose()
    }

    chunks.delete(key)
  }

  function build(world, x, z, key) {
    remove(key)

    const products = patchGeometry(world, x, z)
    const patch = new THREE.Group()
    const land = new THREE.Mesh(products.land, terrainMaterial)
    const roads = new THREE.Mesh(products.roads, roadMaterial)

    land.receiveShadow = true
    roads.receiveShadow = true
    patch.add(land, roads)
    assets.landscape(patch, products, quality)
    chunks.set(key, patch)
    group.add(patch)
  }

  return {
    update(world, change) {
      const across = world.size / CHUNK
      const keys = new Set()

      if (!change) {
        ;[...chunks.keys()].forEach(remove)
        for (let i = 0; i < across * across; i++) keys.add(i)
      } else {
        for (let i = 0; i < change.length; i += 2) {
          const id = change[i]
          const x = id % world.size
          const z = Math.floor(id / world.size)

          for (const row of [z - 1, z, z + 1]) {
            for (const col of [x - 1, x, x + 1]) {
              if (row >= 0 && col >= 0 && row < world.size && col < world.size) {
                keys.add(Math.floor(row / CHUNK) * across + Math.floor(col / CHUNK))
              }
            }
          }
        }
      }

      for (const key of keys)
        build(world, (key % across) * CHUNK, Math.floor(key / across) * CHUNK, key)
    },
    targets: () => [...chunks.values()].map((chunk) => chunk.children[0]),
    dispose: () => [...chunks.keys()].forEach(remove),
  }
}
