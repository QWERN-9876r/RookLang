import {
  Mesh,
  BoxGeometry,
  MeshNormalMaterial,
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
} from 'three'

const panel = document.createElement('div')

panel.style.cssText = 'display: grid; gap: 16px; max-width: 480px; margin: auto'

const canvas = document.createElement('canvas')

canvas.width = 480
canvas.height = 320
canvas.style.cssText = 'width: 100%; height: auto'
panel.append(canvas)

const scene = new Scene()
const camera = new PerspectiveCamera(40, 480 / 320, 0.1, 100)

camera.position.z = 4

const cube = new Mesh(new BoxGeometry(), new MeshNormalMaterial())

scene.add(cube)

const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })

function slider(label, axis, initial) {
  const control = document.createElement('label')
  const value = document.createTextNode('')
  const input = document.createElement('input')

  input.type = 'range'
  input.min = '-180'
  input.max = '180'
  input.value = String(initial)
  input.style.width = '100%'
  control.append(label, value, '°', input)
  panel.append(control)

  function update() {
    value.data = input.value
    cube.rotation[axis] = (input.valueAsNumber * Math.PI) / 180
    renderer.render(scene, camera)
  }

  input.addEventListener('input', update)
  update()
}

slider('Поворот по Y · ', 'y', 35)
slider('Поворот по X · ', 'x', 25)
document.body.append(panel)

export function dispose() {
  panel.remove()
  cube.geometry.dispose()
  cube.material.dispose()
  renderer.dispose()
}
