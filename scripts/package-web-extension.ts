import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { outDir as dist, releaseDir as release } from './build-web-extension.ts'

const { version, icons } = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')) as {
  version: string
  icons: Record<string, string>
}

for (const [size, path] of Object.entries(icons)) {
  const png = readFileSync(join(dist, path))

  if (
    png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    png.readUInt32BE(16) !== Number(size) ||
    png.readUInt32BE(20) !== Number(size)
  ) {
    throw new Error(`Invalid ${size}px extension icon: ${path}`)
  }
}

const licenses = join(dist, 'licenses')

mkdirSync(licenses, { recursive: true })
copyFileSync(new URL('../LICENSE', import.meta.url), join(licenses, 'Rook-MIT.txt'))

for (const font of ['geist', 'geist-mono']) {
  const pkg = import.meta.resolve(`@fontsource-variable/${font}/package.json`)

  copyFileSync(new URL('./LICENSE', pkg), join(licenses, `${font}-OFL.txt`))
}

mkdirSync(release, { recursive: true })

const archive = join(release, `rook-devtools-${version}.zip`)

rmSync(archive, { force: true })
execFileSync('zip', ['-q', '-X', '-r', archive, '.'], { cwd: dist })
console.log(archive)
