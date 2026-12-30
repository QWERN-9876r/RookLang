import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { buildProgram } from '../site/programs.ts'
import { canRunExample } from '../site/src/example-ui.ts'

it('supplies Three.js bindings to the prebuilt example and preserves the JavaScript shown to readers', () => {
  const source = readFileSync(new URL('../site/examples/three.rk', import.meta.url), 'utf8')
  const program = buildProgram(source, { markup: true })

  expect(canRunExample(source, true)).toBe(true)
  expect(canRunExample(source)).toBe(false)
  expect(canRunExample(source + "\nimport { other } from 'other'", true)).toBe(false)
  expect(program.imports).toContain("from 'three'")
  expect(program.imports).not.toContain('rooklang/compiler')

  expect(program.data.code).toContain("from 'three'")
  expect(program.data.executable).not.toContain('import ')
  expect(program.data.executable).toContain('WebGLRenderer')
})
