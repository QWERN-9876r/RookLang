import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { rook } from '../src/vite.ts'

const browser = process.argv[2]

if (browser !== 'chrome' && browser !== 'firefox') {
  throw new Error('Choose a WebExtension build target: chrome or firefox')
}

const editors = fileURLToPath(new URL('../editors/', import.meta.url))
const root = join(editors, 'chrome')
const target = join(editors, browser)
const manifest = join(root, 'manifest.json')

export const outDir = join(target, 'dist')
export const releaseDir = join(target, 'release')

await build({
  configFile: false,
  root,
  base: './',
  plugins: [rook({ declarations: false })],
  build: {
    outDir,
    emptyOutDir: true,
    target: browser === 'chrome' ? 'chrome120' : 'firefox140',
    modulePreload: { polyfill: false },
    rolldownOptions: { input: [join(root, 'devtools.html'), join(root, 'panel.html')] },
  },
})

if (browser === 'firefox') {
  const shared = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, unknown>
  const gecko = JSON.parse(readFileSync(join(target, 'manifest.gecko.json'), 'utf8')) as Record<
    string,
    unknown
  >

  delete shared.minimum_chrome_version

  writeFileSync(
    join(outDir, 'manifest.json'),
    JSON.stringify({ ...shared, ...gecko }, null, 2) + '\n',
  )
} else {
  copyFileSync(manifest, join(outDir, 'manifest.json'))
}
