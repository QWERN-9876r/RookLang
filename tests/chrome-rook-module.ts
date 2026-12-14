import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { compile } from '../src/index.ts'

const runtime = new URL('../src/runtime/index.js', import.meta.url).href

function moduleUrl(name: string): string {
  const file = new URL(`../editors/chrome/${name}.rk`, import.meta.url)
  const result = compile(readFileSync(file, 'utf8'), { filename: fileURLToPath(file) })

  expect(result.diagnostics).toEqual([])

  const output = result.code
    .replaceAll('"rooklang/runtime"', JSON.stringify(runtime))
    .replace(
      /(from\s+)['"]\.\/([\w-]+)\.js['"]/g,
      (_, from: string, dependency: string) => from + JSON.stringify(moduleUrl(dependency)),
    )

  return `data:text/javascript,${encodeURIComponent(output)}`
}

export async function rookModule<T>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ moduleUrl(name))) as T
}
