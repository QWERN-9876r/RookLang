import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { build, createServer } from 'vite'
import { describe, expect, it } from 'vitest'
import { rook } from '../src/vite.ts'

// The Vite plugin (src/vite.ts) and the build of the documentation site with it.

const root = new URL('..', import.meta.url).pathname

// Builds take seconds while the other tests run too.
describe('Vite plugin', { timeout: 30_000 }, () => {
  it('compiles .rk modules and the modules they import', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-'))

    writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib/index.rk'), 'export { double } from "../geom.rk"')
    writeFileSync(
      join(dir, 'geom.rk'),
      'export func double(x number) number {\n    return x * 2\n}\n',
    )
    writeFileSync(join(dir, 'main.rk'), 'import { double } from "./lib"\nconsole.log(double(21))\n')
    await build({
      configFile: false,
      root: dir,
      logLevel: 'silent',
      plugins: [rook()],
      build: { outDir: join(dir, 'dist'), minify: false },
    })

    const assets = join(dir, 'dist', 'assets')
    const [bundle] = readdirSync(assets).filter((name) => name.endsWith('.js'))
    const code = readFileSync(join(assets, bundle!), 'utf8')

    expect(code).toContain('x * 2')
    // Both modules are in the bundle: no import of a .rk file is left.
    expect(code).not.toMatch(/from\s*"[^"]*\.rk"/)
  })

  it('bundles the worker module of go as a worker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-'))

    writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
    writeFileSync(
      join(dir, 'main.rk'),
      'func square(n number) number {\n    return n * n\n}\ndocument.body.append(`${await go square(3)}`)\n',
    )
    await build({
      configFile: false,
      root: dir,
      logLevel: 'silent',
      plugins: [rook()],
      build: { outDir: join(dir, 'dist'), minify: false, target: 'esnext' },
    })

    const assets = join(dir, 'dist', 'assets')
    const files = readdirSync(assets)
    const worker = files.find((name) => name.startsWith('main.rk.goroutines'))
    const main = files.find((name) => name.startsWith('index'))

    expect(worker).toBeDefined()
    expect(readFileSync(join(assets, worker!), 'utf8')).toContain('function square(n)')
    expect(readFileSync(join(assets, worker!), 'utf8')).not.toContain('document.body')
    expect(readFileSync(join(assets, main!), 'utf8')).toContain(`/assets/${worker}`)
    expect(readFileSync(join(assets, main!), 'utf8')).not.toContain('main.rk:4')
  })

  it.each([
    { mode: 'development', profile: undefined, enabled: true },
    { mode: 'development', profile: false, enabled: false },
    { mode: 'production', profile: true, enabled: false },
  ])('profiles a $mode build with profile=$profile', async ({ mode, profile, enabled }) => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-profile-'))

    try {
      writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
      writeFileSync(
        join(dir, 'main.rk'),
        'func inner() number { return 7 }\nasync func outer() number { return await go inner() }\nconsole.log(await go outer())\n',
      )
      await build({
        configFile: false,
        root: dir,
        logLevel: 'silent',
        mode,
        plugins: [rook({ profile })],
        build: { minify: false, target: 'esnext' },
      })

      const assets = join(dir, 'dist', 'assets')
      const files = readdirSync(assets)
      const main = readFileSync(
        join(
          assets,
          files.find((name) => name.startsWith('index'))!,
        ),
        'utf8',
      )
      const worker = readFileSync(
        join(
          assets,
          files.find((name) => name.startsWith('main.rk.goroutines'))!,
        ),
        'utf8',
      )

      expect(main.includes('main.rk:3')).toBe(enabled)
      expect(worker.includes('main.rk:2')).toBe(enabled)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('profiles dev-server browser requests but skips SSR', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-dev-profile-'))
    const server = await createServer({
      configFile: false,
      root: dir,
      plugins: [rook()],
      server: { middlewareMode: true, ws: false },
    })

    try {
      writeFileSync(
        join(dir, 'main.rk'),
        'func work() number { return 7 }\nconsole.log(await go work())\n',
      )

      const browser = await server.transformRequest('/main.rk')
      const ssr = await server.transformRequest('/main.rk', { ssr: true })
      const inspector = 'virtual:rook-runtime-development/inspection.js'
      const order = 'virtual:rook-runtime-development/inspection-order.js'

      expect(browser?.code).toContain('main.rk:2')
      expect(browser?.code).toContain('/@id/__x00__' + inspector)
      expect((await server.transformRequest(inspector))?.code).toContain('/@id/__x00__' + order)
      expect((await server.transformRequest(order))?.code).toContain('function $$inspectionOrder')
      expect(ssr?.code).not.toContain('main.rk:2')
      expect(ssr?.code).not.toContain('virtual:rook-runtime-development')
    } finally {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('produces identical production artifacts regardless of the profiling option', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-production-'))

    try {
      writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
      writeFileSync(
        join(dir, 'main.rk'),
        'func work() number { return 7 }\nconsole.log(await go work())\n',
      )

      const artifacts = async (profile: boolean) => {
        await build({
          configFile: false,
          root: dir,
          logLevel: 'silent',
          mode: 'production',
          plugins: [rook({ profile })],
          build: {
            minify: false,
            sourcemap: true,
            rolldownOptions: { treeshake: false },
          },
          worker: { rolldownOptions: { treeshake: false } },
        })

        const dist = join(dir, 'dist')

        return Object.fromEntries(
          readdirSync(dist, { recursive: true, withFileTypes: true })
            .filter((file) => file.isFile())
            .map((file) => [
              join(relative(dist, file.parentPath), file.name),
              readFileSync(join(file.parentPath, file.name), 'utf8'),
            ]),
        )
      }

      const enabled = await artifacts(true)
      const disabled = await artifacts(false)

      expect(Object.keys(enabled).some((file) => /goroutines.*\.js\.map$/.test(file))).toBe(true)
      expect(enabled).toEqual(disabled)
      expect(Object.values(enabled).join('\n')).not.toMatch(
        /rook\.inspector\.v1|rook-runtime-development|runtime\/development\//,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('puts component styles in a CSS asset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-'))

    writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
    writeFileSync(
      join(dir, 'main.rk'),
      `comp Card() {
    style { p { color: red } }
    return <p>Card</p>
}
document.body.append(<Card />)`,
    )
    await build({
      configFile: false,
      root: dir,
      logLevel: 'silent',
      plugins: [rook({ markup: true })],
      build: { minify: false },
    })

    const assets = join(dir, 'dist', 'assets')
    const names = readdirSync(assets)
    const css = names.find((name) => name.endsWith('.css'))
    const js = names.find((name) => name.endsWith('.js'))

    expect(css).toBeDefined()
    expect(readFileSync(join(assets, css!), 'utf8')).toMatch(/p\.rook-card-\w+/)
    expect(readFileSync(join(assets, js!), 'utf8')).not.toContain('color: red')
  })

  it('stops the build on type errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-vite-'))

    writeFileSync(join(dir, 'index.html'), '<script type="module" src="./main.rk"></script>')
    writeFileSync(join(dir, 'main.rk'), 'const n number = "one"\n')
    await expect(
      build({
        configFile: false,
        root: dir,
        logLevel: 'silent',
        plugins: [rook()],
        build: { outDir: join(dir, 'dist') },
      }),
    ).rejects.toThrow('main.rk:1:18: error: cannot use string as number')
  })
})

describe('documentation site', { timeout: 90_000 }, () => {
  it('is built by Vite: the pages of each language, the guide with its examples', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'rook-site-'))

    await build({
      configFile: join(root, 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    })

    for (const html of ['playground/index.html', 'ru/index.html', 'ru/playground/index.html']) {
      expect(readFileSync(join(outDir, html), 'utf8')).toMatch(/src="(\.\.\/)+assets\/[^"]+\.js"/)
    }

    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version: string
    }
    const assets = join(outDir, 'assets')
    const home = readdirSync(assets)
      .filter((file) => file.endsWith('.js'))
      .map((file) => readFileSync(join(assets, file), 'utf8'))
      .find((code) => code.includes('/releases/tag/v'))

    expect(home).toContain(version)

    const guides = [
      {
        html: 'docs/index.html',
        prefix: '../',
        examples: 'site/examples',
        other: 'site/examples/ru',
      },
      {
        html: 'ru/docs/index.html',
        prefix: '../../',
        examples: 'site/examples/ru',
        other: 'site/examples',
      },
    ]

    for (const guide of guides) {
      const html = readFileSync(join(outDir, guide.html), 'utf8')
      // Relative, so that the site works from any folder, as on GitHub Pages; the script of the
      // page and the chunks it imports at once, which Vite preloads.
      const scripts = [
        ...html.matchAll(
          new RegExp(`"${guide.prefix.replace(/\./g, '\\.')}(assets/[^"]+\\.js)"`, 'g'),
        ),
      ].map((match) => match[1]!)

      expect(scripts.length, guide.html).toBeGreaterThan(0)

      const code = scripts.map((script) => readFileSync(join(outDir, script), 'utf8')).join('\n')
      // Examples are part of the bundle, not loaded after the page is drawn.
      const hello = (dir: string) =>
        JSON.stringify(readFileSync(join(root, dir, 'hello.rk'), 'utf8').trimEnd()).slice(1, 40)

      expect(code).toContain(hello(guide.examples))
      expect(code).not.toContain(hello(guide.other))
    }

    // site/seo.ts: the tags of each page, the files of site/public, the sitemap and robots.txt.
    const docs = readFileSync(join(outDir, 'ru/docs/index.html'), 'utf8')

    expect(docs).toContain('<link rel="canonical" href="https://rooklang.tech/ru/docs/">')
    expect(docs).toContain('<meta property="og:image" content="https://rooklang.tech/og-ru.png">')
    expect(docs).toContain('<link rel="apple-touch-icon" href="../../apple-touch-icon.png">')
    // After <meta charset>, which must come first.
    expect(docs.indexOf('charset')).toBeLessThan(docs.indexOf('og:title'))
    expect(readFileSync(join(outDir, 'index.html'), 'utf8')).toContain('application/ld+json')

    for (const [prefix, title] of [
      ['', 'Compatibility in 1.x'],
      ['ru/', 'Совместимость в 1.x'],
    ]) {
      const path = `${prefix}reference/language/compatibility/`
      const html = readFileSync(join(outDir, path, 'index.html'), 'utf8')

      expect(html).toContain(title)
      expect(html).toContain(`<link rel="canonical" href="https://rooklang.tech/${path}">`)
    }

    expect(readdirSync(outDir)).toEqual(
      expect.arrayContaining(['og-en.png', 'og-ru.png', 'apple-touch-icon.png']),
    )
    expect(readFileSync(join(outDir, 'sitemap.xml'), 'utf8')).toContain(
      '<loc>https://rooklang.tech/ru/playground/</loc>',
    )
    expect(readFileSync(join(outDir, 'robots.txt'), 'utf8')).toContain('sitemap.xml')
  })
})
