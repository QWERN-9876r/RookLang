import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { build, createServer } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { rook } from '../src/vite.ts'

describe('Vite declarations', { timeout: 30_000 }, () => {
  it('resolves generated declarations for .rk imports in TypeScript', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-declarations-'))
    const write = (file: string, contents: string) => writeFileSync(join(root, file), contents)

    try {
      write('index.html', '<script type="module" src="./main.ts"></script>')
      write('data.rk', 'export interface Point { x number }\nexport const x = 42')
      write('panel.rk', 'export comp Panel() { return <strong>Panel</strong> }')
      write(
        'app.rk',
        `import { Point, x } from "./data.rk"
import { Panel } from "./panel.rk"
const panel = <Panel />
export func point() Point { return { x } }`,
      )
      write(
        'main.ts',
        `import { point } from './app.rk';
const x: number = point().x;
console.log(x);
`,
      )
      await build({
        configFile: false,
        root,
        logLevel: 'silent',
        plugins: [rook({ markup: true })],
      })

      expect(readFileSync(join(root, 'app.d.rk.ts'), 'utf8')).toContain('from "./data.rk"')
      expect(readFileSync(join(root, 'panel.d.rk.ts'), 'utf8')).toContain('export {};')

      const program = ts.createProgram([join(root, 'main.ts')], {
        allowArbitraryExtensions: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: true,
        strict: true,
        types: [],
      })

      expect(ts.getPreEmitDiagnostics(program).map(({ messageText }) => messageText)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('updates dependent declarations and removes sidecars on unlink in dev', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-dev-declarations-'))
    const leaf = join(root, 'leaf.rk')
    const declarations = join(root, 'main.d.rk.ts')
    const source = join(root, 'main.rk')

    writeFileSync(leaf, 'export const x = 1')
    writeFileSync(join(root, 'mid.rk'), 'export { x } from "./leaf.rk"')
    writeFileSync(source, 'import { x } from "./mid.rk"\nexport const y = x')

    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      plugins: [rook()],
    })

    try {
      await server.transformRequest('/main.rk')
      expect(readFileSync(declarations, 'utf8')).toContain('y: number')
      writeFileSync(leaf, 'export const x = "one"')
      server.watcher.emit('change', leaf)
      await vi.waitFor(() => expect(readFileSync(declarations, 'utf8')).toContain('y: string'))
      rmSync(source)
      server.watcher.emit('unlink', source)
      await vi.waitFor(() => expect(existsSync(declarations)).toBe(false))
    } finally {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('invalidates checked modules and sidecars on declaration and tsconfig changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-vite-ts-refresh-'))
    const write = (file: string, value: string) => writeFileSync(join(root, file), value)
    const types = join(root, 'data.d.ts')
    const config = join(root, 'tsconfig.json')

    write('data.js', 'export const value = 1')
    write('data.d.ts', 'export declare const value: number')
    write('other.d.ts', 'export declare const value: number')
    write('main.rk', 'import { value } from "./data.js"\nconst n number = value')
    write('alias.rk', 'import { value } from "@data"\nexport const result = value')
    write('tsconfig.json', '{"compilerOptions":{"paths":{"@data":["./other.d.ts"]}}}')

    const server = await createServer({
      configFile: false,
      root,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      plugins: [rook()],
    })

    try {
      expect((await server.transformRequest('/main.rk'))?.code).toContain('const n = value')
      expect(readFileSync(join(root, 'alias.d.rk.ts'), 'utf8')).toContain('result: number')

      write('data.d.ts', 'export declare const value: string')
      server.watcher.emit('change', types)
      await expect(server.transformRequest('/main.rk')).rejects.toThrow(
        'cannot use string as number',
      )

      write('tsconfig.json', '{"compilerOptions":{"paths":{"@data":["./data.d.ts"]}}}')
      server.watcher.emit('change', config)
      await vi.waitFor(() =>
        expect(readFileSync(join(root, 'alias.d.rk.ts'), 'utf8')).toContain('result: string'),
      )
    } finally {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
