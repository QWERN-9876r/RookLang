import * as THREE from 'three'
import { positionY } from './terrain.js'

function point(world, id, lift = 0) {
  return new THREE.Vector3(
    (id % world.size) + 0.5,
    positionY(world, id) + lift,
    Math.floor(id / world.size) + 0.5,
  )
}

export function actors(scene, assets, reduced) {
  const structures = new Map()
  const figure = assets.geo(new THREE.CylinderGeometry(0.18, 0.31, 0.59, 6))
  const skull = assets.geo(new THREE.SphereGeometry(0.16, 8, 5))
  const people = [figure, skull, assets.box].map(
    (geometry) => new THREE.InstancedMesh(geometry, assets.paint('#ffffff'), 4096),
  )
  const palette = ['#e7d28f', '#cb8155', '#e3b58a', '#8dd8ca', '#e2bb72', '#afc5db']
  const shirt = new THREE.Color()
  const cargo = new THREE.Color()
  const person = new THREE.Object3D()
  const attachment = new THREE.Object3D()
  const matrix = new THREE.Matrix4()
  const targets = new Map()
  const previous = new Map()
  const appearances = new Map()
  const dirty = new Set()
  const ring = new THREE.Mesh(
    assets.geo(new THREE.RingGeometry(0.68, 0.86, 24)),
    new THREE.MeshBasicMaterial({
      color: '#ffc572',
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      side: THREE.DoubleSide,
    }),
  )
  const line = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      color: '#84fadb',
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    }),
  )

  for (const body of people) {
    body.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    body.count = 0
    body.frustumCulled = false
    scene.add(body)
  }

  ring.rotation.x = -Math.PI / 2
  ring.renderOrder = 8
  ring.visible = false
  line.renderOrder = 7
  scene.add(ring, line)

  let world
  let focus
  let duration = 50
  let updatedAt = 0

  function update(snapshot, now, reset, interval, terrainChanged) {
    if (reset) {
      previous.clear()
      targets.clear()
      appearances.clear()
      dirty.clear()
    }

    world = snapshot
    duration = interval
    updatedAt = now

    const ids = new Set(snapshot.homes.map((home) => home.id))

    for (const [id, model] of structures) {
      // A new world can reuse building IDs at different positions.
      if (reset || !ids.has(id)) {
        scene.remove(model)
        structures.delete(id)
      }
    }

    for (const home of snapshot.homes) {
      if (structures.has(home.id)) continue

      const model = assets.building(home.type)

      model.position.copy(point(world, home.pos))
      model.userData.appear = reset ? -Infinity : now
      model.scale.setScalar(reduced.matches ? 1.59 : 1.59 * (reset ? 1 : 0.06))
      model.rotation.y = home.type === 1 ? 0 : (Math.PI / 2) * (home.id % 4)
      model.userData.home = home.id
      structures.set(home.id, model)
      scene.add(model)
    }

    for (const unit of world.units) {
      const was = appearances.get(unit.id)
      const old = targets.get(unit.id)

      if (terrainChanged || was?.pos !== unit.pos) {
        const current = point(world, unit.pos)

        targets.set(unit.id, current)
        previous.set(unit.id, old ?? current)
        dirty.add(unit.id)
      } else if (dirty.has(unit.id)) {
        previous.set(unit.id, old)
      }

      if (!was || was.next !== unit.next || was.cargo !== unit.cargo || was.state !== unit.state)
        dirty.add(unit.id)
      appearances.set(unit.id, {
        pos: unit.pos,
        next: unit.next,
        cargo: unit.cargo,
        state: unit.state,
      })
    }

    for (const mesh of people) mesh.count = world.units.length
  }

  function draw(now) {
    if (!world) return

    const alpha = reduced.matches ? 1 : Math.min(1, (now - updatedAt) / duration)
    const scale = world.size === 256 ? 1.22 : 1

    for (const model of structures.values()) {
      const visible = reduced.matches ? 1 : Math.min(1, (now - model.userData.appear) / 230)

      model.scale.setScalar(scale * 1.59 * (0.25 + 0.75 * visible))
    }

    if (!dirty.size) return

    for (const i of dirty) {
      const unit = world.units[i]
      const start = previous.get(unit.id)
      const end = targets.get(unit.id)
      const [x, z] =
        unit.next >= 0
          ? [(unit.next % world.size) + 0.5, Math.floor(unit.next / world.size) + 0.5]
          : [end.x + end.x - start.x, end.z + end.z - start.z]
      const yaw = x === end.x && z === end.z ? 0 : Math.atan2(x - end.x, z - end.z)

      person.position.lerpVectors(start, end, alpha)
      person.rotation.y = yaw
      person.scale.setScalar(1.35 * scale)
      person.updateMatrix()
      if (focus?.kind === 'unit' && focus.id === unit.id)
        ring.position
          .copy(person.position)
          .addScalar(0)
          .setY(person.position.y + 0.09)
      attachment.position.set(0, 0.34, 0)
      attachment.scale.setScalar(1)
      attachment.updateMatrix()
      people[0].setMatrixAt(i, matrix.multiplyMatrices(person.matrix, attachment.matrix))
      shirt.set(unit.state === 5 ? '#e5aa66' : palette[unit.id % palette.length])
      people[0].setColorAt(i, shirt)

      attachment.position.y = 0.73
      attachment.updateMatrix()
      people[1].setMatrixAt(i, matrix.multiplyMatrices(person.matrix, attachment.matrix))
      people[1].setColorAt(i, shirt.set('#e5b28a'))

      attachment.position.set(0, 0.4, -0.3)
      attachment.scale.set(unit.cargo ? 0.37 : 0, unit.cargo ? 0.38 : 0, unit.cargo ? 0.32 : 0)
      attachment.updateMatrix()
      people[2].setMatrixAt(i, matrix.multiplyMatrices(person.matrix, attachment.matrix))
      people[2].setColorAt(i, cargo.set(unit.cargo === 1 ? '#925333' : '#646e82'))
    }

    for (const mesh of people) {
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }

    if (alpha >= 1) dirty.clear()
  }

  return {
    update,
    draw,
    selection(selected, pos, path) {
      focus = selected
      ring.visible = pos >= 0
      if (pos >= 0) ring.position.copy(point(world, pos, 0.09))
      ring.scale.setScalar(selected?.kind === 'home' ? 1.8 : 1)
      line.geometry.dispose()
      line.geometry = new THREE.BufferGeometry().setFromPoints(
        path.map((id) => point(world, id, 0.14)),
      )
      line.visible = path.length > 1
    },
    targets: () => [...structures.values(), people[0], people[1]],
    dispose() {
      people.forEach((mesh) => mesh.dispose())
      ring.material.dispose()
      line.geometry.dispose()
      line.material.dispose()
    },
  }
}
