import { readFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import { buildDeclarations } from './build-declarations.ts'
import type { Markup } from '../compiler/compile.ts'
import {
  DEVELOPMENT_RUNTIME,
  FLATBUFFERS_RUNTIME_MODULE,
  RUNTIME_MODULE,
  SERVER_MODULE,
} from '../compiler/runtime-module.ts'
import { formatDiagnostic } from '../compiler/diagnostics.ts'
import { compileForBrowserDevelopment } from '../project/compile.ts'
import { developmentRuntime } from '../project/development/runtime.ts'
import { SourceFile } from '../compiler/source.ts'

// A Vite plugin for Rook: `.rk` modules are compiled when Vite loads them, with type
// checking, so `import { App } from "./app.rk"` works in a Vite project. Type errors stop the
// build and show up in the browser overlay of the dev server. `app.rk.goroutines.js` is the
// worker module of `go` in app.rk, which Vite bundles as a worker: it is not a file, and its
// path has no query, since Vite drops the query of a worker's URL. The compiled code imports the
// runtime, "rooklang/runtime", of the plugin's own package.

const GOROUTINES = '.goroutines.js'
const STYLESHEET = '.rook.css'
// A virtual ID keeps the overlay out of Vite's package resolver and dependency pre-bundling.
const DEV_RUNTIME = '\0' + DEVELOPMENT_RUNTIME

/** The loader of `.rk` files of `rook run`: .ts in src, .js in the package. */
const LOADER = new URL(
  `../project/execution/loader${extname(fileURLToPath(import.meta.url))}`,
  import.meta.url,
).href

export interface RookPluginOptions {
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean
  /** Emit declarations for .rk imports in the build output. Defaults to true. */
  declarations?: boolean
  /** Show goroutines in Chrome DevTools Performance. Defaults to development builds. */
  profile?: boolean
  /**
   * Markup and components, for every `.rk` file; by default as the package.json of the file
   * says, `"rook": { "markup": true }`.
   */
  markup?: Markup
}

export function rook(options: RookPluginOptions = {}): Plugin {
  const typeCheck = options.typeCheck ?? true
  let root = process.cwd()
  let profile = false
  let devServer: ViteDevServer | undefined
  const stylesheets = new Map<string, string>()

  return {
    name: 'rooklang',
    // Vite bundles workers with plugins of their own: the worker modules of `go` need this one too,
    // and they are ES modules.
    config(config) {
      const plugins = config.worker?.plugins

      return {
        worker: {
          format: 'es',
          plugins: () => [...(plugins?.() ?? []), rook({ ...options, declarations: false })],
        },
      }
    },
    configureServer(server) {
      devServer = server
      if (typeCheck) watchTypeScriptInput(server)
    },
    generateBundle() {
      if (!typeCheck || options.declarations === false) return

      for (const asset of buildDeclarations(root, options.markup)) {
        this.emitFile({ type: 'asset', ...asset })
      }
    },
    configResolved(config) {
      root = config.root
      profile =
        options.profile !== false && (config.command === 'serve' || config.mode === 'development')
    },
    resolveId(source, importer) {
      if (profile && source.startsWith(DEVELOPMENT_RUNTIME)) {
        const name = source.slice(DEVELOPMENT_RUNTIME.length)

        if (/^[\w-]+\.js$/.test(name)) return DEV_RUNTIME + name
      }

      if (profile && importer?.startsWith(DEV_RUNTIME) && /^\.\/[\w-]+\.js$/.test(source)) {
        return DEV_RUNTIME + source.slice(2)
      }

      if (stylesheets.has(source)) return source

      // The runtime of the compiled code is the one of this compiler, whichever the project has.
      if (
        source === RUNTIME_MODULE ||
        source === SERVER_MODULE ||
        source === FLATBUFFERS_RUNTIME_MODULE
      ) {
        return fileURLToPath(import.meta.resolve(source))
      }

      const [path = source] = source.split('?')

      if (!path.endsWith(`.rk${GOROUTINES}`)) return null
      if (!isAbsolute(path)) return resolve(dirname(importer ?? join(root, 'index.html')), path)

      // `/app.rk.goroutines.js` from the dev server is a path in the root.
      return path.startsWith(root) ? path : join(root, path)
    },
    load(id) {
      const [path = id] = id.split('?')

      if (profile && path.startsWith(DEV_RUNTIME))
        return developmentRuntime(path.slice(DEV_RUNTIME.length))
      if (stylesheets.has(path)) return stylesheets.get(path)
      if (!path.endsWith(`.rk${GOROUTINES}`)) return null

      return readFileSync(path.slice(0, -GOROUTINES.length), 'utf8')
    },
    transform(source, id, transformOptions) {
      const [name = id, query] = id.split('?')
      const worker = name.endsWith(`.rk${GOROUTINES}`)
      const path = worker ? name.slice(0, -GOROUTINES.length) : name

      // `app.rk?raw` and the like are left to Vite; it adds queries of its own to workers.
      if (!path.endsWith('.rk') || (query !== undefined && !worker)) return null

      // Imports keep `.rk`: Vite resolves them and gives them to this plugin again.
      const css = !worker && transformOptions?.ssr !== true ? path + STYLESHEET : undefined
      const result = compileForBrowserDevelopment(
        source,
        {
          filename: path,
          rewriteImports: false,
          typeCheck,
          markup: options.markup,
          css: css === undefined ? undefined : { import: css },
          // In Node, as under Vitest, a worker thread loads the module itself, `app.rk?goroutines`,
          // with the loader of `rook run`, which it imports first: it has no Vite.
          ...(transformOptions?.ssr === true
            ? { workerUrl: `./${basename(path)}?goroutines`, nodeLoader: LOADER }
            : { workerUrl: `./${basename(path)}${GOROUTINES}` }),
        },
        profile && !transformOptions?.ssr ? relative(root, path) : undefined,
      )
      const file = new SourceFile(relative(root, path), source)
      // Vite counts columns from 0.
      const loc = (start: number) => {
        const { line, column } = file.position(start)

        return { line, column: column - 1 }
      }

      for (const warning of result.warnings) {
        this.warn({
          message: formatDiagnostic(file, warning, 'warning'),
          id,
          loc: loc(warning.start),
        })
      }

      if (result.diagnostics.length > 0) {
        this.error({
          message: result.diagnostics.map((d) => formatDiagnostic(file, d)).join('\n\n'),
          id,
          loc: loc(result.diagnostics[0]!.start),
        })
      }

      // The code of imported decorators is inlined here, and their types are used: when an
      // imported module changes, this one is compiled again.
      for (const dependency of result.dependencies) {
        this.addWatchFile(resolve(dirname(path), dependency))
      }

      if (css !== undefined) {
        const code = result.css ?? ''
        const module = devServer?.moduleGraph.getModuleById(css)

        if (module && stylesheets.get(css) !== code) devServer?.moduleGraph.invalidateModule(module)
        stylesheets.set(css, code)
      }

      return worker
        ? { code: result.worker ?? '', map: result.workerMap ?? null }
        : { code: result.code, map: result.map ?? null }
    },
  }
}

function watchTypeScriptInput(server: ViteDevServer): void {
  const invalidate = (file: string) => {
    if (!/\.d\.[cm]?ts$/.test(file) && !/^tsconfig(?:\..+)?\.json$/.test(basename(file))) return

    let changed = false
    const seen = new Set<Parameters<typeof server.moduleGraph.invalidateModule>[0]>()

    for (const [id, module] of server.moduleGraph.idToModuleMap) {
      const path = id.split('?')[0] ?? id

      if (path.endsWith('.rk') || path.endsWith(`.rk${GOROUTINES}`)) {
        server.moduleGraph.invalidateModule(module, seen)
        changed = true
      }
    }

    if (changed) server.ws.send({ type: 'full-reload' })
  }

  for (const event of ['add', 'change', 'unlink'] as const) server.watcher.on(event, invalidate)
}
