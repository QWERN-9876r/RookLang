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
import { join, parse } from 'node:path'
import webpack from 'webpack'
import { describe, expect, it, vi } from 'vitest'
import { rook } from '../src/webpack.ts'
import { monorepoTypeWatchProject, typeWatchProject } from './type-watch-project.ts'

function compilerFor(root: string, outDir = 'dist') {
  return webpack({
    mode: 'development',
    context: root,
    entry: './main.rk',
    output: { path: join(root, outDir), filename: 'bundle.js' },
    plugins: [rook()],
  })
}

function bundle(root: string, outDir?: string) {
  const compiler = compilerFor(root, outDir)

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

function watchBuilds(root: string) {
  const compiler = compilerFor(root)
  const watchFileSystem = compiler.watchFileSystem

  if (!watchFileSystem) throw new Error('webpack has no filesystem watcher')

  // Webpack delivers stats before replacing its filesystem watch set.
  const subscriptions = vi.spyOn(watchFileSystem, 'watch')
  const results: webpack.Stats[] = []
  let fatal: Error | undefined
  const watcher = compiler.watch({ aggregateTimeout: 40, poll: 100 }, (error, stats) => {
    if (error) fatal = error
    if (stats) results.push(stats)
  })

  if (!watcher) throw new Error('webpack did not start watching')

  return {
    count: () => results.length,
    built: (after: number, check: (stats: webpack.Stats) => void) =>
      vi.waitFor(
        () => {
          if (fatal) throw fatal

          expect(results.length).toBeGreaterThan(after)
          expect(subscriptions).toHaveBeenCalledTimes(results.length)
          check(results.at(-1)!)
        },
        { timeout: 10_000 },
      ),
    missing: (stats: webpack.Stats, path: string) => {
      expect(stats.compilation.missingDependencies.has(path), path).toBe(true)
      // A missing path has a null timestamp after Watchpack finishes its initial scan.
      expect(watcher.watcher?.getInfo?.().fileTimeInfoEntries.get(path), path).toBeNull()
    },
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        watcher.close((error) => (error ? reject(error) : resolve())),
      )
      await new Promise<void>((resolve) => compiler.close(() => resolve()))
    },
  }
}

describe('webpack plugin', { timeout: 30_000 }, () => {
  it('compiles imported Rook modules and writes declarations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-webpack-'))

    try {
      mkdirSync(join(root, 'lib'))
      writeFileSync(
        join(root, 'lib/math.rk'),
        'export func double(x number) number {\n    return x * 2\n}\n',
      )
      writeFileSync(
        join(root, 'main.rk'),
        'import { double } from "./lib/math.rk"\nconsole.log(double(21))\n',
      )

      const stats = await bundle(root, 'release')

      expect(stats.hasErrors()).toBe(false)
      expect(readFileSync(join(root, 'release/bundle.js'), 'utf8')).toContain('x * 2')
      expect(readFileSync(join(root, 'release/lib/math.d.rk.ts'), 'utf8')).toContain('double')
      expect(existsSync(join(root, 'lib/math.d.rk.ts'))).toBe(false)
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
      expect(stats.compilation.getAsset('main.d.rk.ts')).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rebuilds for declarations and tsconfig changes, including after a type error', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-webpack-type-watch-')))
    const edit = typeWatchProject(root)
    const { built, close, count, missing } = watchBuilds(root)
    const sidecar = join(root, 'dist/main.d.rk.ts')
    const declaration = join(root, 'value.d.ts')

    try {
      await built(0, (stats) => {
        expect(stats.hasErrors()).toBe(false)
        expect(readFileSync(sidecar, 'utf8')).toContain('selected: number')
        expect(existsSync(join(root, 'main.d.rk.ts'))).toBe(false)
      })

      const beforeEdit = count()

      edit.declaration('string')
      await built(beforeEdit, (stats) => {
        expect(stats.toString()).toContain('cannot use string as number')
        expect(stats.compilation.getAsset('main.d.rk.ts')).toBeUndefined()
      })

      const beforeConfig = count()

      edit.config('string')
      await built(beforeConfig, (stats) => {
        expect(stats.hasErrors()).toBe(false)
        expect(readFileSync(sidecar, 'utf8')).toContain('selected: string')
      })

      const beforeExtends = count()

      edit.inheritConfig()
      await built(beforeExtends, (stats) =>
        expect(stats.toString()).toContain('cannot use string as number'),
      )

      const beforeInherited = count()

      edit.inherited('string')
      await built(beforeInherited, (stats) => expect(stats.hasErrors()).toBe(false))

      const beforeRemoval = count()

      edit.removeDeclaration()
      await built(beforeRemoval, (stats) => {
        expect(stats.hasErrors()).toBe(false)
        missing(stats, declaration)
      })

      const beforeAdd = count()

      edit.declaration('number')
      await built(beforeAdd, (stats) =>
        expect(stats.toString()).toContain('cannot use number as string'),
      )
    } finally {
      await close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('watches shared monorepo declarations and inherited configs before they exist', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-webpack-monorepo-')))
    const { app, config, declaration, writeConfig, writeDeclaration } =
      monorepoTypeWatchProject(root)
    const { built, close, count, missing } = watchBuilds(app)
    const sidecar = join(app, 'dist/main.d.rk.ts')
    const selected = (type: string) => (stats: webpack.Stats) => {
      expect(stats.hasErrors()).toBe(false)
      expect(readFileSync(sidecar, 'utf8')).toContain(`selected: ${type}`)
    }
    const rebuild = (change: () => void, check: (stats: webpack.Stats) => void) => {
      const before = count()

      change()

      return built(before, check)
    }

    try {
      await built(0, (stats) => {
        selected('any')(stats)
        missing(stats, declaration)
        missing(stats, config)
        expect(
          stats.compilation.missingDependencies.has(join(parse(root).root, 'tsconfig.json')),
        ).toBe(false)
      })
      await rebuild(() => writeConfig('number'), selected('number'))
      await rebuild(
        () => writeDeclaration('string'),
        (stats) => expect(stats.toString()).toContain('cannot use string as number'),
      )
      await rebuild(
        () => rmSync(config),
        (stats) => {
          expect(stats.hasErrors()).toBe(false)
          missing(stats, config)
        },
      )
      await rebuild(() => writeConfig('string'), selected('string'))
      await rebuild(
        () => rmSync(declaration),
        (stats) => {
          selected('string')(stats)
          missing(stats, declaration)
        },
      )
      await rebuild(
        () => writeDeclaration('number'),
        (stats) => expect(stats.toString()).toContain('cannot use number as string'),
      )
    } finally {
      await close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
