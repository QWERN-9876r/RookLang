import * as THREE from 'three'
import { SEA } from './terrain.js'

export function ocean(scene) {
  const geometry = new THREE.PlaneGeometry(800, 800)
  const material = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: { time: { value: 0 }, center: { value: 64 }, side: { value: 128 } },
    vertexShader: `
      varying vec3 surface;
      void main() {
        vec4 point = modelMatrix * vec4(position, 1.0);
        surface = point.xyz;
        gl_Position = projectionMatrix * viewMatrix * point;
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform float center;
      uniform float side;
      varying vec3 surface;
      void main() {
        vec2 p = surface.xz - vec2(center);
        float r = length(p / vec2(0.91, 0.79)) / side;
        float tide = sin(p.x * 0.17 + p.y * 0.37 + sin(p.x * 0.115) * 2.0 + time * 0.48);
        float ribbon = pow(max(0.0, tide), 24.0) * (0.3 + 0.7 * sin(p.x * 0.26 - p.y * 0.17 + time) * 0.5);
        float glint = pow(max(0.0, sin(p.x * 0.29 - p.y * 0.25 + time * 0.35)), 8.0) * 0.012;
        vec3 deep = vec3(0.035, 0.15, 0.20);
        vec3 shoal = vec3(0.13, 0.43, 0.43);
        vec3 color = mix(shoal, deep, smoothstep(0.34, 0.66, r));
        gl_FragColor = vec4(color + ribbon * 0.028 + glint, 0.69 + smoothstep(0.34, 0.47, r) * 0.31);
      }
    `,
  })
  const plane = new THREE.Mesh(geometry, material)

  plane.position.y = SEA
  plane.rotation.x = -Math.PI / 2
  plane.renderOrder = 2
  scene.add(plane)

  return {
    plane,
    update(size) {
      plane.position.x = size / 2
      plane.position.z = size / 2
      material.uniforms.center.value = size / 2
      material.uniforms.side.value = size
    },
    frame(time) {
      material.uniforms.time.value = time / 1000
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}
