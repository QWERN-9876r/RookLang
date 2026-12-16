import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Compiler, WebpackPluginInstance } from 'webpack'
import { viteDeclarations } from './vite-declarations.ts'
import type { Markup } from '../compiler/compile.ts'
import {
  FLATBUFFERS_RUNTIME_MODULE,
  RUNTIME_MODULE,
  SERVER_MODULE,
} from '../compiler/runtime-module.ts'

const PLUGIN = 'RookWebpackPlugin'
const GOROUTINES = '.goroutines.js'
const LOADER = fileURLToPath(
  new URL(`./webpack-loader${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
)

export interface RookWebpackPluginOptions {
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean
  /** Generate TypeScript declaration sidecars for imports of .rk files. Defaults to true. */
  declarations?: boolean
  /**
   * Markup and components, for every `.rk` file; by default as the package.json of the file
   * says, `"rook": { "markup": true }`.
   */
  markup?: Markup
}

/** Adds `.rk` modules to webpack, with type checking and worker chunks for `go`. */
export class RookWebpackPlugin implements WebpackPluginInstance {
  private readonly options: RookWebpackPluginOptions

  constructor(options: RookWebpackPluginOptions = {}) {
    this.options = options
  }

  apply(compiler: Compiler): void {
    const typeCheck = this.options.typeCheck ?? true
    const declarations =
      typeCheck && this.options.declarations !== false ? viteDeclarations(this.options) : null

    compiler.options.module.rules.push({
      test: /\.rk$/,
      type: 'javascript/auto',
      use: [{ loader: LOADER, options: this.options }],
    })

    compiler.hooks.beforeRun.tap(PLUGIN, () => declarations?.refresh(compiler.context))
    compiler.hooks.watchRun.tap(PLUGIN, () => declarations?.refresh(compiler.context))
    compiler.hooks.normalModuleFactory.tap(PLUGIN, (factory) => {
      factory.hooks.beforeResolve.tap(PLUGIN, (data) => {
        if (!data) return

        const { request } = data
        const runtime =
          request === RUNTIME_MODULE ||
          request === SERVER_MODULE ||
          request === FLATBUFFERS_RUNTIME_MODULE

        if (runtime) {
          data.request = fileURLToPath(import.meta.resolve(request))
        } else if (request.endsWith(`.rk${GOROUTINES}`)) {
          data.request = `${request.slice(0, -GOROUTINES.length)}?goroutines`
        }
      })
    })
  }
}

export function rook(options: RookWebpackPluginOptions = {}): RookWebpackPlugin {
  return new RookWebpackPlugin(options)
}
