import * as THREE from 'three'
import { instance } from './terrain.js'

const PINE_COLORS = ['#417457', '#3e8063', '#507e55']
const WALLS = ['#e7d0a6', '#cfb68c', '#c6935b', '#a7aaa0']
const ROOFS = ['#a54e37', '#50768b', '#875937', '#665968']
const STONE = '#9b9a91'
const WOOD = '#6e4a36'

export function models() {
  const geometries = new Set()
  const materials = new Set()
  const colors = new Map()
  const geo = (value) => (geometries.add(value), value)
  const material = (args) => {
    const value = new THREE.MeshStandardMaterial({ roughness: 0.87, ...args })

    materials.add(value)

    return value
  }
  const paint = (color) => {
    if (!colors.has(color)) colors.set(color, material({ color }))

    return colors.get(color)
  }
  const box = geo(new THREE.BoxGeometry(1, 1, 1))
  const trunk = geo(new THREE.CylinderGeometry(0.09, 0.15, 1, 5))
  const pine = geo(new THREE.ConeGeometry(0.65, 1.4, 6))
  const canopy = geo(new THREE.IcosahedronGeometry(0.64, 0))
  const boulder = geo(new THREE.DodecahedronGeometry(0.6, 0))
  const roof = geo(new THREE.ExtrudeGeometry(roofShape(), { depth: 1, bevelEnabled: false }))

  function mesh(parent, geometry, material, x, y, z, sx, sy, sz) {
    const item = new THREE.Mesh(geometry, material)

    item.position.set(x, y, z)
    item.scale.set(sx, sy, sz)
    item.castShadow = true
    item.receiveShadow = true
    parent.add(item)

    return item
  }

  function block(parent, color, x, y, z, sx, sy, sz) {
    return mesh(parent, box, paint(color), x, y, z, sx, sy, sz)
  }

  function landscape(group, { trees, rocks, bridges }, quality) {
    if (trees.length) {
      group.add(
        instance(trunk, paint(WOOD), trees, (object, [x, y, z, variant]) => {
          object.position.set(x + 0.5, y + 0.48, z + 0.5)
          object.scale.setScalar(0.76 + variant * 0.45)
        }),
      )
      for (const [i, shape] of [pine, canopy].entries()) {
        const choices = trees.filter(([x, , z]) => ((x + z) % 4 === 0 ? i === 1 : i === 0))

        if (!choices.length) continue

        const leaves = instance(
          shape,
          paint('#ffffff'),
          choices,
          (object, [x, y, z, variant], id, batch) => {
            object.position.set(x + 0.5, y + 1.02 + variant * 0.65, z + 0.5)
            object.rotation.y = variant * Math.PI
            object.scale.setScalar(0.82 + variant * 0.74)
            batch.setColorAt(id, new THREE.Color(PINE_COLORS[(x + z) % PINE_COLORS.length]))
          },
        )

        leaves.castShadow = quality.shadows
        group.add(leaves)
        if (i === 0)
          group.add(
            instance(shape, paint('#568463'), choices, (object, [x, y, z, variant]) => {
              object.position.set(x + 0.5, y + 1.8 + variant * 0.6, z + 0.5)
              object.scale.setScalar(0.62 + variant * 0.4)
            }),
          )
      }
    }

    if (rocks.length)
      group.add(
        instance(boulder, paint(STONE), rocks, (object, [x, y, z, variant]) => {
          object.position.set(x + 0.5, y + 0.06, z + 0.5)
          object.scale.set(variant * 1.4, variant * 0.82, variant * 1.1)
          object.rotation.set(variant, variant * 3, 0.1)
        }),
      )
    if (bridges.length) {
      group.add(
        instance(box, paint('#a3744f'), bridges, (object, [x, y, z, north]) => {
          object.position.set(x + 0.5, y, z + 0.5)
          object.scale.set(north ? 0.76 : 1, 0.15, north ? 1 : 0.76)
        }),
      )
      for (const edge of [-0.31, 0.31]) {
        group.add(
          instance(box, paint('#6e4e3a'), bridges, (object, [x, y, z, north]) => {
            object.position.set(x + 0.5 + north * edge, y + 0.29, z + 0.5 + (1 - north) * edge)
            object.scale.set(north ? 0.09 : 1, 0.07, north ? 1 : 0.09)
          }),
        )
        group.add(
          instance(box, paint(WOOD), bridges, (object, [x, y, z, north]) => {
            object.position.set(x + 0.5 + north * edge, y * 0.46, z + 0.5 + (1 - north) * edge)
            object.scale.set(0.13, y + 0.33, 0.13)
          }),
        )
      }
    }
  }

  function building(type) {
    const group = new THREE.Group()
    const wide = type === 0 ? 1.12 : 1
    const gable = mesh(group, roof, paint(ROOFS[type]), 0, 1.22, -0.62, 1.38 * wide, 0.76, 1.24)

    gable.castShadow = true
    block(group, STONE, 0, 0.12, 0, 1.52 * wide, 0.24, 1.34)
    block(group, WALLS[type], 0, 0.72, 0, 1.28 * wide, 1.08, 1.08)
    block(group, '#534138', 0, 0.47, 0.557, 0.36, 0.61, 0.05)
    block(group, '#eab66b', -0.44, 0.82, 0.557, 0.2, 0.28, 0.05)
    block(group, '#eab66b', 0.44, 0.82, 0.557, 0.2, 0.28, 0.05)
    block(group, WOOD, 0, 1.16, 0.555, 1.29 * wide, 0.11, 0.06)

    if (type === 0) {
      block(group, '#9d624c', -0.35, 1.79, -0.24, 0.22, 0.65, 0.24)
      block(group, '#a97d58', 0, 0.16, 0.75, 0.62, 0.16, 0.32)
    } else if (type === 1) {
      block(group, '#bc9672', 0.77, 0.15, 0.47, 1.3, 0.18, 0.81)
      for (let plank = 0; plank < 14; plank++) {
        block(
          group,
          plank % 3 ? '#aa8055' : '#be9268',
          0.74 + plank * 0.26,
          0.1,
          -0.02,
          0.25,
          0.14,
          0.59,
        )
      }

      for (const x of [1.32, 2.55, 3.78]) {
        for (const z of [-0.31, 0.26]) block(group, WOOD, x, -0.51, z, 0.09, 1.56, 0.11)
      }

      block(group, WOOD, 0.78, 1.12, 0.52, 0.08, 2.24, 0.08)
      block(group, '#f4e3b2', 1.01, 2.08, 0.52, 0.49, 0.27, 0.06)
    } else if (type === 2) {
      for (const z of [-0.36, 0.02, 0.4]) {
        const log = mesh(group, trunk, paint('#9f6b44'), 0.86, 0.26, z, 1.45, 0.93, 1.45)

        log.rotation.z = Math.PI / 2
      }
    } else {
      for (const [x, z] of [
        [0.81, 0.44],
        [1.01, 0.03],
        [0.81, -0.38],
      ]) {
        mesh(group, boulder, paint('#a9a79c'), x, 0.25, z, 0.69, 0.63, 0.53)
      }
    }

    return group
  }

  return {
    geo,
    material,
    paint,
    landscape,
    building,
    box,
    dispose() {
      geometries.forEach((value) => value.dispose())
      materials.forEach((value) => value.dispose())
    },
  }
}

function roofShape() {
  const profile = new THREE.Shape()

  profile.moveTo(-0.57, 0)
  profile.lineTo(0.57, 0)
  profile.lineTo(0, 0.88)
  profile.closePath()

  return profile
}
