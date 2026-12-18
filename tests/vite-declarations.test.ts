import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { build, createServer } from 'vite'
import { describe, expect, it } from 'vitest'
import { rook } from '../src/vite.ts'

describe('Vite declarations', { timeout: 30_000 }, () => {
  it('resolves generated declarations for .rk imports in TypeScript', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-declarations-'))
    const write = (file: string, contents: string) => writeFileSync(join(root, file), contents)

    try {
      mkdirSync(join(root, 'src'))
      write('index.html', '<script type="module" src="./src/main.ts"></script>')
      write('src/shape.rk', 'export interface Point { x number }')
      write('src/data.rk', 'export const x = 42')
      write('src/panel.rk', 'export comp Panel() { return <strong>Panel</strong> }')
      write(
        'src/app.rk',
        `import { Point } from "./shape.rk"
import { x } from "./data.rk"
import { Panel } from "./panel.rk"
const panel = <Panel />
export func point() Point { return { x } }`,
      )
      write(
        'src/main.ts',
        `import { point } from './app.rk';
const x: number = point().x;
console.log(x);
`,
      )
      await build({
        configFile: false,
        root,
        logLevel: 'silent',
        build: { outDir: 'release' },
        plugins: [rook({ markup: true })],
      })

      expect(existsSync(join(root, 'src/app.d.rk.ts'))).toBe(false)
      expect(readFileSync(join(root, 'release/src/app.d.rk.ts'), 'utf8')).toContain(
        'from "./shape.rk"',
      )
      expect(readFileSync(join(root, 'release/src/panel.d.rk.ts'), 'utf8')).toContain('export {};')

      const program = ts.createProgram([join(root, 'src/main.ts')], {
        allowArbitraryExtensions: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: true,
        rootDirs: [join(root, 'src'), join(root, 'release/src')],
        strict: true,
        types: [],
      })

      expect(ts.getPreEmitDiagnostics(program).map(({ messageText }) => messageText)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the dev server from writing declarations at startup or when files are added', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-dev-declarations-'))
    const added = join(root, 'added.rk')

    writeFileSync(join(root, 'main.rk'), 'export const y = 1')

    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      plugins: [rook()],
    })

    try {
      expect((await server.transformRequest('/main.rk'))?.code).toContain('const y = 1')
      expect(existsSync(join(root, 'main.d.rk.ts'))).toBe(false)

      writeFileSync(added, 'export const x = 2')
      server.watcher.emit('add', added)

      expect((await server.transformRequest('/added.rk'))?.code).toContain('const x = 2')
      expect(existsSync(join(root, 'added.d.rk.ts'))).toBe(false)
      expect(existsSync(join(root, 'dist'))).toBe(false)
    } finally {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('invalidates checked modules on declaration and tsconfig changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-ts-refresh-'))
    const write = (file: string, value: string) => writeFileSync(join(root, file), value)
    const types = join(root, 'data.d.ts')
    const config = join(root, 'tsconfig.json')

    write('data.js', 'export const value = 1')
    write('data.d.ts', 'export declare const value: number')
    write('number.d.ts', 'export type Amount = number')
    write('string.d.ts', 'export type Amount = string')
    write('main.rk', 'import { value } from "./data.js"\nconst n number = value')
    write('alias.rk', 'import { Amount } from "@data"\nexport const result Amount = 1')
    write('tsconfig.json', '{"compilerOptions":{"paths":{"@data":["./number.d.ts"]}}}')

    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      plugins: [rook()],
    })

    try {
      expect((await server.transformRequest('/main.rk'))?.code).toContain('const n = value')
      expect((await server.transformRequest('/alias.rk'))?.code).toContain('const result = 1')

      write('data.d.ts', 'export declare const value: string')
      server.watcher.emit('change', types)
      await expect(server.transformRequest('/main.rk')).rejects.toThrow(
        'cannot use string as number',
      )

      write('tsconfig.json', '{"compilerOptions":{"paths":{"@data":["./string.d.ts"]}}}')
      server.watcher.emit('change', config)
      await expect(server.transformRequest('/alias.rk')).rejects.toThrow(
        'cannot use number as string',
      )
    } finally {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
