import { basename, dirname, relative, resolve } from 'node:path'
import type { LoaderDefinitionFunction } from 'webpack'
import { formatDiagnostic } from '../compiler/diagnostics.ts'
import { compileWithDependencies } from '../project/compile.ts'
import { SourceFile } from '../compiler/source.ts'
import type { RookWebpackPluginOptions } from './webpack.ts'

const LOADER: LoaderDefinitionFunction<RookWebpackPluginOptions> = function (source) {
  const options = this.getOptions()
  const worker = this.resourceQuery === '?goroutines'
  const result = compileWithDependencies(
    source,
    {
      filename: this.resourcePath,
      rewriteImports: false,
      typeCheck: options.typeCheck,
      markup: options.markup,
      ...(worker ? {} : { workerUrl: `./${basename(this.resourcePath)}.goroutines.js` }),
    },
    (dependencies) => {
      for (const [path, version] of dependencies) {
        // Watchpack needs the missing lookup, and the module snapshot must detect its creation.
        if (version === null) this.addMissingDependency(path)
        this.addDependency(path)
      }
    },
  )
  const file = new SourceFile(relative(this.rootContext, this.resourcePath), source)

  for (const warning of result.warnings) {
    this.emitWarning(new Error(formatDiagnostic(file, warning, 'warning')))
  }

  for (const dependency of result.dependencies) {
    this.addDependency(resolve(dirname(this.resourcePath), dependency))
  }

  if (result.diagnostics.length > 0) {
    throw new Error(
      result.diagnostics.map((diagnostic) => formatDiagnostic(file, diagnostic)).join('\n\n'),
    )
  }

  const code = worker ? (result.worker ?? '') : result.code
  const map = worker ? result.workerMap : result.map

  this.callback(null, code, map ? { ...map, file: map.file ?? this.resourcePath } : undefined)
}

export default LOADER
