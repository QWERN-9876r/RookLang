import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

it.each([
  ['dom', 'document.createElement("button")'],
  ['pixi', 'new $$pixijs$Sprite()'],
  ['custom', 'new Token()'],
])('compiles the live %s piece without shipping the decorator', (name, operation) => {
  const filename = resolve('site/rook-demo', name + '.rk')
  const { code, diagnostics } = compile(readFileSync(filename, 'utf8'), { filename, markup: true })

  expect(diagnostics).toEqual([])
  expect(code).toContain(operation)
  expect(code).toContain('move(step)')
  if (name === 'pixi') {
    expect(code).toContain('requestAnimationFrame(tick)')
    expect(code).toContain('cancelAnimationFrame(frame)')
    expect(code).toContain('sprite.x = x')
  }

  expect(code).not.toMatch(/comptime|rooklang\/compiler|\.markup\b|@chess|@pixijs/)
})

it('compiles the Three.js card into a mesh rendered on a canvas', () => {
  const filename = resolve('site/rook-demo/three.rk')
  const { code, diagnostics } = compile(readFileSync(filename, 'utf8'), { filename, markup: true })

  expect(diagnostics).toEqual([])
  expect(code).toContain('new Cube()')
  expect(code).toContain('scene.add(child)')
  expect(code).toContain('renderer.render(scene, camera)')
  expect(code).not.toContain('rooklang/compiler')
})
