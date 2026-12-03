import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import webpack from 'webpack'
import { describe, expect, it } from 'vitest'
import { rook } from '../src/webpack.ts'

function bundle(root: string) {
  const compiler = webpack({
    mode: 'development',
    context: root,
    entry: './main.rk',
    output: { path: join(root, 'dist'), filename: 'bundle.js' },
    plugins: [rook()],
  })

  return new Promise<webpack.Stats>((resolve, reject) => {
    compiler.run((error, stats) => {
      if (error) {
        compiler.close(() => reject(error))

        return
      }

      if (!stats) {
        compiler.close(() => reject(new Error('webpack did not return compilation stats')))

        return
      }

      compiler.close((closeError) => (closeError ? reject(closeError) : resolve(stats)))
    })
  })
}

describe('webpack plugin', { timeout: 30_000 }, () => {
  it('compiles imported Rook modules and writes declarations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-webpack-'))

    try {
      writeFileSync(
        join(root, 'math.rk'),
        'export func double(x number) number {\n    return x * 2\n}\n',
      )
      writeFileSync(
        join(root, 'main.rk'),
        'import { double } from "./math.rk"\nconsole.log(double(21))\n',
      )

      const stats = await bundle(root)

      expect(stats.hasErrors()).toBe(false)
      expect(readFileSync(join(root, 'dist/bundle.js'), 'utf8')).toContain('x * 2')
      expect(readFileSync(join(root, 'math.d.rk.ts'), 'utf8')).toContain('double')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('compiles goroutines as worker chunks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-webpack-worker-'))

    try {
      writeFileSync(
        join(root, 'main.rk'),
        'func square(n number) number {\n    return n * n\n}\ndocument.body.append(`${await go square(3)}`)\n',
      )

      const stats = await bundle(root)
      const assets = stats.toJson({ all: false, assets: true }).assets ?? []
      const bundles = assets
        .map(({ name }) => (name ? readFileSync(join(root, 'dist', name), 'utf8') : ''))
        .filter((code) => code !== '')

      expect(stats.hasErrors()).toBe(false)
      expect(stats.hasWarnings(), stats.toString({ errorDetails: true })).toBe(false)
      expect(bundles.some((code) => code.includes('function square(n)'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('stops the build on type errors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-webpack-error-'))

    try {
      writeFileSync(join(root, 'main.rk'), 'const n number = "one"\n')

      const stats = await bundle(root)

      expect(stats.toString()).toContain('main.rk:1:18: error: cannot use string as number')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
