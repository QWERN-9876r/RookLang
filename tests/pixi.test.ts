import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { compile, complete } from '../src/index.ts'

const filename = fileURLToPath(new URL('../examples/pixi.rk', import.meta.url))
const scene = readFileSync(filename, 'utf8')

function compileScene(source = scene) {
  return compile(source, { filename, rewriteImports: false })
}

it('uses a public Rook package entry and emits only the scene constructors in use', () => {
  const { code, diagnostics } = compileScene()

  expect(diagnostics).toEqual([])
  expect(code).toContain('new $$pixijs$Container()')
  expect(code).toContain('new $$pixijs$Text()')
  expect(code).toContain('.style.fontSize = 32;')
  expect(code).toContain('.on("pointertap",')
  expect(code).toContain('.text = String(count);')
  expect(code).toContain('.addChild(')
  expect(code).toContain('$$Canvas($$children')
  expect(code).not.toMatch(/Sprite|FederatedPointerEvent|rooklang\/compiler|comptime|\.markup\b/)
  expect(code).not.toMatch(/createElement\("(text|container)"\)/)
})

it('uses PixiJS types for the text style, events, sprites and component boundaries', () => {
  for (const [before, after, expected] of [
    ['fontSize={32}', 'fontSize={false}', 'cannot use bool as number'],
    ['count++', 'count += event.foo', 'FederatedPointerEvent has no member "foo"'],
    ['<container>', '<container><sprite texture={1} />', 'cannot use number as Texture'],
    ['<Canvas><View /></Canvas>', '<div><View /></div>', 'cannot use Container as DOM content'],
    ['<View />', '<span />', 'expected child Container, got HTMLSpanElement'],
  ] as const) {
    const { diagnostics } = compileScene(scene.replace(before, after))

    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]!.message).toContain(expected)
  }

  expect(compileScene(scene.replace('count++', 'count += event.global.x')).diagnostics).toEqual([])
})

it('completes imported schema attributes with their PixiJS types', () => {
  const text = scene.replace('fontSize={32}', 'fo')
  const { items } = complete(text, text.indexOf('fo ') + 2, { filename })

  expect(items).toContainEqual({ name: 'fontSize', kind: 'attribute', detail: 'number' })
})

it('passes an empty scene array to Canvas and keeps the DOM canvas separate', () => {
  const path = fileURLToPath(new URL('../packages/rook-pixi/index.rk', import.meta.url))
  const { code, diagnostics } = compile(readFileSync(path, 'utf8'), { filename: path })

  expect(diagnostics).toEqual([])
  expect(code).toContain('function $$Canvas(children = []')
  expect(code).toContain('document.createElement("canvas")')
  expect(code).toContain('app.stage.addChild(child)')
  expect(code).not.toContain('document.createDocumentFragment()')
})
