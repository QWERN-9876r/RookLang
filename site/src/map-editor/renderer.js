import * as THREE from 'three'
import { BRIDGE, MAX_SPAN } from '../../examples/js/map-editor/world.js'
import { actors } from './actors.js'
import { islandCamera } from './camera.js'
import { models } from './models.js'
import { ocean } from './ocean.js'
import { elevation, positionY, terrain } from './terrain.js'
import { overview } from './overview.js'

export function renderMap(host, quality, reduced) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { alpha: false, antialias: quality.antialias })

  if (!context) return overview(host)

  const renderer = new THREE.WebGLRenderer({ canvas, context })
  const scene = new THREE.Scene()
  const camera = islandCamera()
  const assets = models()
  const ground = terrain(scene, assets, quality)
  const characters = actors(scene, assets, reduced)
  const water = ocean(scene)
  const cursor = new THREE.InstancedMesh(
    assets.geo(new THREE.PlaneGeometry(0.94, 0.94)),
    new THREE.MeshBasicMaterial({
      color: '#ffc16a',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.53,
      depthTest: false,
    }),
    65536,
  )
  const mark = new THREE.Object3D()
  const completed = new THREE.InstancedMesh(
    cursor.geometry,
    new THREE.MeshBasicMaterial({
      color: '#f5cb91',
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    }),
    MAX_SPAN,
  )
  const grid = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      color: '#63dcc2',
      transparent: true,
      opacity: 0.8,
      depthTest: false,
    }),
  )
  const ray = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  const sun = new THREE.DirectionalLight('#fff0d3', 2.15)
  const dimensions = { width: 1, height: 1 }

  let world
  let drew = false
  let invalidated = true
  let finishedAt = -Infinity

  renderer.setClearColor('#12343f')
  renderer.setPixelRatio(quality.antialias ? Math.min(1.6, globalThis.devicePixelRatio || 1) : 1)
  renderer.shadowMap.enabled = quality.shadows
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.16
  sun.castShadow = quality.shadows
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 0.12
  sun.shadow.bias = -0.0008
  sun.shadow.radius = 3
  scene.add(sun, sun.target, new THREE.HemisphereLight('#d2edf2', '#b69b6b', 1.54))
  cursor.frustumCulled = false
  cursor.renderOrder = 6
  cursor.count = 0
  grid.renderOrder = 5
  grid.visible = false
  mark.rotation.x = -Math.PI / 2
  completed.count = 0
  completed.frustumCulled = false
  completed.renderOrder = 4
  scene.add(cursor, grid, completed)
  host.prepend(canvas)

  function resize(w, h) {
    if (w < 1 || h < 1) return
    dimensions.width = w
    dimensions.height = h
    renderer.setSize(w, h, false)
    camera.resize(w, h)
    invalidated = true
  }

  const observer = new ResizeObserver(([entry]) =>
    resize(entry.contentRect.width, entry.contentRect.height),
  )

  observer.observe(host)
  resize(host.clientWidth, host.clientHeight)

  function regions() {
    const points = []
    const size = world.size
    const half = size / 2

    for (let i = 4; i < size - 4; i += 2) {
      points.push(
        half,
        0.34 + elevation(world.cells[i * size + half]),
        i,
        half,
        0.34 + elevation(world.cells[(i + 1) * size + half]),
        i + 1,
      )
      points.push(
        i,
        0.34 + elevation(world.cells[half * size + i]),
        half,
        i + 1,
        0.34 + elevation(world.cells[half * size + i + 1]),
        half,
      )
    }

    grid.geometry.dispose()
    grid.geometry = new THREE.BufferGeometry()
    grid.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  }

  function preview(cells, valid) {
    cursor.count = world ? cells.length : 0
    cursor.material.color.set(valid ? '#ffca76' : '#f68678')
    for (const [i, id] of cells.entries()) {
      mark.position.set(
        (id % world.size) + 0.5,
        positionY(world, id) + 0.105,
        Math.floor(id / world.size) + 0.5,
      )
      mark.updateMatrix()
      cursor.setMatrixAt(i, mark.matrix)
    }

    cursor.instanceMatrix.needsUpdate = true
    invalidated = true
  }

  function showBridge(change, now) {
    if (reduced.matches || !quality.ambient) return

    let count = 0

    for (let i = 0; i < change.length; i += 2) {
      if (!(change[i + 1] & BRIDGE)) continue

      const id = change[i]

      mark.position.set(
        (id % world.size) + 0.5,
        positionY(world, id) + 0.12,
        Math.floor(id / world.size) + 0.5,
      )
      mark.updateMatrix()
      completed.setMatrixAt(count++, mark.matrix)
    }

    if (count) {
      completed.count = count
      completed.instanceMatrix.needsUpdate = true
      finishedAt = now + 240
    }
  }

  return {
    available: true,
    resize,
    update(snapshot, change, now, interval) {
      world = snapshot
      if (!change) {
        camera.frame(world.size)
        water.update(world.size)

        const s = world.size

        sun.position.set(s * 0.24, s * 0.8, s * 0.8)
        sun.target.position.set(s / 2, 0, s / 2)
        Object.assign(sun.shadow.camera, {
          left: -s * 0.54,
          right: s * 0.54,
          top: s * 0.54,
          bottom: -s * 0.54,
          far: s * 2,
        })
        sun.shadow.camera.updateProjectionMatrix()
        preview([], true)
        completed.count = 0
      }

      if (!change || change.length) {
        ground.update(world, change)
        regions()
        renderer.shadowMap.needsUpdate = true
        if (change) showBridge(change, now)
      }

      characters.update(world, now, !change, interval, !change || change.length > 0)
      invalidated = true
    },
    preview,
    select(selected, pos, route) {
      characters.selection(selected, pos, route)
      invalidated = true
    },
    setRegions(visible) {
      grid.visible = visible
      invalidated = true
    },
    hit(x, y, select) {
      if (!world || !drew) return null

      const rect = canvas.getBoundingClientRect()

      pointer.set(((x - rect.left) / rect.width) * 2 - 1, 1 - ((y - rect.top) / rect.height) * 2)
      ray.setFromCamera(pointer, camera.camera)

      const surfaces = ground.targets()
      const candidates = select
        ? [...characters.targets(), ...surfaces, water.plane]
        : [...surfaces, water.plane]
      const hit = ray.intersectObjects(candidates, select)[0]

      if (!hit) return null
      if (hit.instanceId !== undefined) {
        const unit = world.units[hit.instanceId]

        return unit ? { pos: unit.pos, unit: unit.id } : null
      }

      let object = hit.object

      while (object && object.userData.home === undefined) object = object.parent
      if (object)
        return {
          pos: world.homes.find((home) => home.id === object.userData.home).pos,
          home: object.userData.home,
        }

      const col = Math.floor(hit.point.x)
      const row = Math.floor(hit.point.z)

      if (row < 0 || col < 0 || row >= world.size || col >= world.size) return null

      return { pos: row * world.size + col }
    },
    zoom(factor) {
      camera.zoom(factor)
      invalidated = true
    },
    pan(dx, dy) {
      camera.pan(dx, dy, dimensions.width, dimensions.height)
      invalidated = true
    },
    frame() {
      if (world) camera.frame(world.size)
      invalidated = true
    },
    draw(now, moving, force = false) {
      if (!world || (!force && !invalidated && (reduced.matches || (!moving && !quality.ambient))))
        return false
      water.frame(quality.ambient && !reduced.matches && !force ? now : 0)
      if (completed.count) {
        const fade = (finishedAt - now) / 240

        if (force || reduced.matches || fade <= 0) completed.count = 0
        else completed.material.opacity = Math.min(1, fade) * 0.67
      }

      characters.draw(now)
      renderer.render(scene, camera.camera)
      invalidated = false
      drew = true

      return true
    },
    dispose() {
      observer.disconnect()
      ground.dispose()
      assets.dispose()
      characters.dispose()
      water.dispose()
      cursor.dispose()
      completed.dispose()
      completed.material.dispose()
      cursor.material.dispose()
      grid.geometry.dispose()
      grid.material.dispose()
      sun.shadow.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

export function previewLine(size, start, end) {
  if (start == null || end == null) return []

  const x = start % size
  const z = Math.floor(start / size)
  const dx = (end % size) - x
  const dz = Math.floor(end / size) - z
  const distance = Math.max(Math.abs(dx), Math.abs(dz), 1)

  return Array.from(
    { length: distance + 1 },
    (_, step) =>
      (z + Math.round((dz * step) / distance)) * size + x + Math.round((dx * step) / distance),
  )
}
