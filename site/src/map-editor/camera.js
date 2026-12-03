import * as THREE from 'three'

export function islandCamera() {
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1600)
  const target = new THREE.Vector3()
  const facing = new THREE.Vector3(0.82, 0.87, 0.96).normalize()
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), facing).normalize()
  const away = new THREE.Vector3(-right.z, 0, right.x)
  let size = 128
  let aspect = 1

  function update() {
    const radius = size * Math.max(0.345, 0.48 / aspect)

    camera.left = -radius * aspect
    camera.right = radius * aspect
    camera.top = radius
    camera.bottom = -radius
    camera.position.copy(target).addScaledVector(facing, size * 2.4)
    camera.lookAt(target)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }

  return {
    camera,
    resize(w, h) {
      aspect = w / Math.max(1, h)
      update()
    },
    frame(side) {
      size = side
      target.set(size * 0.5, 0.6, size * 0.495)
      camera.zoom = 1
      update()
    },
    pan(dx, dy, width, height) {
      target.addScaledVector(right, ((-dx / width) * (camera.right - camera.left)) / camera.zoom)
      target.addScaledVector(
        away,
        (((-dy / height) * (camera.top - camera.bottom)) / camera.zoom) * 1.72,
      )
      target.x = THREE.MathUtils.clamp(target.x, size * 0.11, size * 0.89)
      target.z = THREE.MathUtils.clamp(target.z, size * 0.11, size * 0.89)
      update()
    },
    zoom(factor) {
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, 0.76, 8)
      update()
    },
  }
}
