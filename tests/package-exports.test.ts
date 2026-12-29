import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'vite'
import { beforeAll, describe, expect, it } from 'vitest'
import { compile, complete } from '../src/index.ts'
import { rook } from '../src/integrations/vite.ts'
import { markupProject } from './project.ts'

const dir = markupProject('rook-consumer-')
const library = markupProject('rook-library-')
const filename = join(dir, 'app.rk')
const app = `import { Switch, Card } from "@demo/ui/index.rk"
comp App() {
    state enabled = false
    return <Card><Switch label="News" bind:checked={enabled} /></Card>
}
document.body.append(<App />)`

function npm(cwd: string, ...args: string[]) {
  return execFileSync(
    'npm',
    [
      ...args,
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--cache',
      markupProject('rook-npm-cache-'),
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  ).trim()
}

describe('public Rook sources', () => {
  beforeAll(() => {
    writeFileSync(
      join(library, 'package.json'),
      JSON.stringify({
        name: '@demo/ui',
        version: '1.0.0',
        type: 'module',
        rook: { markup: true },
        exports: {
          './index.rk': { import: './src/index.rk' },
          './*.rk': './src/*.rk',
          './private.rk': null,
          '.': './index.js',
        },
      }),
    )
    mkdirSync(join(library, 'src'))
    writeFileSync(
      join(library, 'src/index.rk'),
      'export { Switch } from "./switch.rk"\nexport { Card } from "./card.rk"',
    )
    writeFileSync(
      join(library, 'src/switch.rk'),
      'export comp Switch(bind checked bool, label string) { return <input type="checkbox" bind:checked={checked} aria-label={label} /> }',
    )
    writeFileSync(
      join(library, 'src/card.rk'),
      'export comp Card(children Content) { return <div>{children}</div> }',
    )
    writeFileSync(join(library, 'src/private.rk'), 'export const secret = 1')
    writeFileSync(join(library, 'index.js'), 'export const version = 1')
    writeFileSync(join(library, 'index.d.ts'), 'export const version: number')
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { module: 'nodenext', strict: true } }),
    )
    writeFileSync(join(dir, 'app.rk'), app)
    npm(dir, 'install', join(library, npm(library, 'pack')))
  }, 30000)

  it('checks a packed dependency through CLI, Vite and completion', async () => {
    execFileSync(
      process.execPath,
      [new URL('../src/cli.ts', import.meta.url).pathname, 'check', filename],
      { cwd: dir },
    )
    expect(
      compile('import { version } from "@demo/ui"\nconst n string = version', {
        filename,
      }).diagnostics.map((d) => d.message),
    ).toEqual(['cannot use number as string'])
    expect(
      compile('import { Card } from "@demo/ui/card.rk"\nconst card = <Card>Test</Card>', {
        filename,
      }).diagnostics,
    ).toEqual([])

    const decisions: string[] = []

    compile(app, { filename, explain: ({ message }) => decisions.push(message) })
    expect(decisions[0]).toContain(join('node_modules', '@demo', 'ui', 'src', 'index.rk'))

    const source = app.replace('label="News"', 'la')
    const items = complete(source, source.indexOf(' la ') + 3, { filename }).items

    expect(items.map((item) => item.name)).toContain('label')
    expect(
      compile(app.replace('"News"', '{1}'), { filename }).diagnostics.map((d) => d.message),
    ).toEqual(['cannot use number as string for "label" of <Switch>'])
    await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      plugins: [rook({ profile: false, declarations: false })],
      build: { write: false, rollupOptions: { input: filename } },
    })
  }, 30000)

  it('reports the import once for unavailable component information', () => {
    for (const [name, reason] of [
      ['@demo/ui/private.rk', 'not exported'],
      ['@demo/ui/missing.rk', 'cannot find module'],
      ['unknown-package/index.rk', 'cannot find package'],
      ['unknown-package', 'missing component information'],
    ] as const) {
      const { diagnostics } = compile(app.replace('@demo/ui/index.rk', name), { filename })

      expect(diagnostics.map((d) => d.message)).toHaveLength(1)
      expect(diagnostics[0]?.message).toContain(name)
      expect(diagnostics[0]?.message).toContain(reason)
    }
  })
})
