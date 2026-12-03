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
})
