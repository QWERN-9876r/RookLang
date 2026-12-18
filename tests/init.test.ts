import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const cli = new URL('../src/cli.ts', import.meta.url)
const projects: string[] = []

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-init-')))

  projects.push(root)

  return root
}

function rook(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli.pathname, ...args], { cwd, encoding: 'utf8' })
}

afterEach(() => {
  for (const root of projects.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('rook init', () => {
  it('initializes a Vite project with tests and refuses to overwrite it', () => {
    const dir = project()
    const first = rook(dir, 'init', 'rook-app')
    const root = join(dir, 'rook-app')
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as unknown

    expect(first.status).toBe(0)
    expect(pkg).toMatchObject({
      name: 'rook-app',
      scripts: { build: 'vite build', preview: 'vite preview', test: 'vitest run' },
    })

    const vite = readFileSync(join(root, 'vite.config.ts'), 'utf8')

    expect(vite).toContain('plugins: [rook()]')
    expect(vite).toContain("'**/*.{test,spec}.rk'")
    expect(JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'))).toMatchObject({
      compilerOptions: { allowArbitraryExtensions: true, rootDirs: ['src', 'dist/src'] },
    })
    expect(existsSync(join(root, 'src/counter.test.rk'))).toBe(true)
    expect(existsSync(join(root, '.vscode/extensions.json'))).toBe(true)

    const app = readFileSync(join(root, 'src/main.rk'), 'utf8')
    const styles = readFileSync(join(root, 'src/main.css'), 'utf8')

    expect(app).toContain('href="https://rooklang.tech/"')
    expect(app).toContain('<svg class="logo"')
    expect(styles).toContain('.counter:hover')
    expect(styles).toContain('background: #000')
    expect(rook(root, 'check', 'src').status).toBe(0)

    const conflict = rook(dir, 'init', 'rook-app')

    expect(conflict.status).toBe(1)
    expect(conflict.stderr).toBe(
      `rook: cannot initialize: ${join(root, 'package.json')} already exists\n`,
    )
  })

  it.each([
    [[], '.'],
    [['child'], 'child'],
  ])('resolves arguments %j from the directory where npm run was called', (args, target) => {
    const root = project()
    const nested = join(root, 'nested')
    const manifest = JSON.stringify({ type: 'module', scripts: { rook: 'node rook.mjs' } })

    writeFileSync(join(root, 'package.json'), manifest)
    writeFileSync(join(root, 'rook.mjs'), `import ${JSON.stringify(cli.href)};\n`)
    mkdirSync(nested)

    const result = spawnSync('npm', ['run', 'rook', '--', 'init', ...args], {
      cwd: nested,
      encoding: 'utf8',
    })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(existsSync(join(nested, target, 'vite.config.ts'))).toBe(true)
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(manifest)
  })
})
