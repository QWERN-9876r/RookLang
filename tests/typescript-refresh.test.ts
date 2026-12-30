import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

function project(run: (write: (file: string, text: string) => void, root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'rook-ts-refresh-'))
  const write = (file: string, text: string) => {
    const path = join(root, file)

    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }

  try {
    run(write, root)
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
}

function diagnostics(source: string, filename: string): string[] {
  return compile(source, { filename, emit: false }).diagnostics.map(({ message }) => message)
}

it('reads an edited transitive declaration through an unchanged Rook re-export', () => {
  project((write, root) => {
    const source = `import { item, alias } from "./bridge.rk"
const first number = item.value
const second number = alias.value`
    const filename = join(root, 'main.rk')
    const declaration = 'node_modules/widget/model.d.ts'

    write('node_modules/widget/package.json', '{"name":"widget","types":"index.d.ts"}')
    write('node_modules/widget/index.d.ts', 'export * from "./model.js"')
    write(declaration, 'export interface Item { value: number }; export declare const item: Item')
    write(
      'bridge.rk',
      'import { item } from "widget"\nexport { item } from "widget"\nexport const alias = item',
    )

    expect(diagnostics(source, filename)).toEqual([])
    write(declaration, 'export interface Item { value: string }; export declare const item: Item')
    expect(diagnostics(source, filename)).toEqual([
      'cannot use string as number',
      'cannot use string as number',
    ])
  })
})

it('finds a new declaration beside JavaScript and drops it when the file is removed', () => {
  project((write, root) => {
    const source = 'import { value } from "./data.js"\nconst n number = value'
    const filename = join(root, 'main.rk')

    write('data.js', 'export const value = "one"')
    expect(diagnostics(source, filename)).toEqual([])
    write('data.d.ts', 'export declare const value: string')
    expect(diagnostics(source, filename)).toEqual(['cannot use string as number'])
    rmSync(join(root, 'data.d.ts'))
    expect(diagnostics(source, filename)).toEqual([])
  })
})

it('updates aliases when tsconfig changes, is removed or is created nearer the module', () => {
  project((write, root) => {
    const source = 'import { value } from "@data"\nconst n number = value'
    const filename = join(root, 'app/main.rk')
    const config = (path: string) =>
      JSON.stringify({ compilerOptions: { paths: { '@data': [path] } } })

    write('number.d.ts', 'export declare const value: number')
    write('string.d.ts', 'export declare const value: string')
    write('app/package.json', '{}')
    write('tsconfig.json', config('./number.d.ts'))
    expect(diagnostics(source, filename)).toEqual([])
    write('tsconfig.json', config('./string.d.ts'))
    expect(diagnostics(source, filename)).toEqual(['cannot use string as number'])
    write('app/tsconfig.json', config('../number.d.ts'))
    expect(diagnostics(source, filename)).toEqual([])
    rmSync(join(root, 'app/tsconfig.json'))
    expect(diagnostics(source, filename)).toEqual(['cannot use string as number'])
    rmSync(join(root, 'tsconfig.json'))
    expect(diagnostics(source, filename)).toEqual([])
  })
})

it('updates inherited paths used inside declarations when the base config is edited', () => {
  project((write, root) => {
    const source = 'import { item } from "./api.js"\nconst n number = item.value'
    const filename = join(root, 'main.rk')
    const config = (path: string) =>
      JSON.stringify({ compilerOptions: { paths: { '@model': [path] } } })

    write('tsconfig.json', '{"extends":"./config/base.json"}')
    write('config/base.json', config('./number.d.ts'))
    write('config/number.d.ts', 'export interface Item { value: number }')
    write('config/string.d.ts', 'export interface Item { value: string }')
    write('api.d.ts', 'import type { Item } from "@model"; export declare const item: Item')

    expect(diagnostics(source, filename)).toEqual([])
    write('config/base.json', config('./string.d.ts'))
    expect(diagnostics(source, filename)).toEqual(['cannot use string as number'])
  })
})

it('updates ambient packages and their global types when tsconfig changes', () => {
  project((write, root) => {
    const source = 'const n number = fixtureValue'
    const filename = join(root, 'main.rk')
    const config = (types: string[]) =>
      write('tsconfig.json', JSON.stringify({ compilerOptions: { types } }))

    write('node_modules/@types/numeric/index.d.ts', 'declare const fixtureValue: number')
    write('node_modules/@types/textual/index.d.ts', 'declare const fixtureValue: string')
    config(['numeric'])
    expect(diagnostics(source, filename)).toEqual([])
    config(['textual'])
    expect(diagnostics(source, filename)).toEqual(['cannot use string as number'])
    write('node_modules/@types/textual/index.d.ts', 'declare const fixtureValue: number')
    expect(diagnostics(source, filename)).toEqual([])
  })
})

it('preserves the identity of imported classes across equivalent configurations', () => {
  project((write, root) => {
    const source = `import { Token } from "widget"
import { token } from "./nested/bridge.rk"
const selected Token = token`

    write('tsconfig.json', '{}')
    write('nested/tsconfig.json', '{}')
    write('node_modules/widget/package.json', '{"name":"widget","types":"index.d.ts"}')
    write(
      'node_modules/widget/index.d.ts',
      'export declare class Token { private readonly tag: void }; export declare const token: Token',
    )
    write('nested/bridge.rk', 'export { token } from "widget"')

    expect(diagnostics(source, join(root, 'main.rk'))).toEqual([])
  })
})

it('recognizes one external class across different tsconfigs but checks its origin and arguments', () => {
  project((write, root) => {
    write('tsconfig.json', '{}')
    write('nested/tsconfig.json', '{"compilerOptions":{"typeRoots":["./types"]}}')
    for (const name of ['widget', 'other']) {
      write('node_modules/' + name + '/package.json', JSON.stringify({ name, types: 'index.d.ts' }))
      write(
        'node_modules/' + name + '/index.d.ts',
        'export declare class Token<T> { private tag: T }; export declare const token: Token<number>',
      )
    }

    write('nested/bridge.rk', 'export { token } from "widget"')

    const check = (pkg: string, arg: string) =>
      diagnostics(
        `import { Token } from "${pkg}"
import { token } from "./nested/bridge.rk"
const selected Token<${arg}> = token`,
        join(root, 'main.rk'),
      )

    expect(check('widget', 'number')).toEqual([])
    expect(check('widget', 'string')).toHaveLength(1)
    expect(check('other', 'number')).toHaveLength(1)
  })
})
