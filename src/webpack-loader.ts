import { basename, dirname, relative, resolve } from 'node:path'
import type { LoaderDefinitionFunction } from 'webpack'
import { formatDiagnostic } from './diagnostics.ts'
import { compile } from './index.ts'
import { SourceFile } from './source.ts'
import type { RookWebpackPluginOptions } from './webpack.ts'

const LOADER: LoaderDefinitionFunction<RookWebpackPluginOptions> = function (source) {
  const options = this.getOptions()
  const worker = this.resourceQuery === '?goroutines'
  const result = compile(source, {
    filename: this.resourcePath,
    rewriteImports: false,
    typeCheck: options.typeCheck,
    markup: options.markup,
    ...(worker ? {} : { workerUrl: `./${basename(this.resourcePath)}.goroutines.js` }),
  })
  const file = new SourceFile(relative(this.rootContext, this.resourcePath), source)

  for (const warning of result.warnings) {
    this.emitWarning(new Error(formatDiagnostic(file, warning, 'warning')))
  }

  if (result.diagnostics.length > 0) {
    throw new Error(
      result.diagnostics.map((diagnostic) => formatDiagnostic(file, diagnostic)).join('\n\n'),
    )
  }

  for (const dependency of result.dependencies) {
    this.addDependency(resolve(dirname(this.resourcePath), dependency))
  }

  const code = worker ? (result.worker ?? '') : result.code
  const map = worker ? result.workerMap : result.map

  this.callback(null, code, map ? { ...map, file: map.file ?? this.resourcePath } : undefined)
}

export default LOADER
