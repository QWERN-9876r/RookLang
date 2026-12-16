import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { resolveRookModule } from './aliases.ts'
import type { CoreCompileOptions, Markup } from '../compiler/compile.ts'
import type { Diagnostic } from '../compiler/diagnostics.ts'
import type { FlatBufferSchema } from '../compiler/declarations/flatbuffer-schema.ts'
import { compile } from './compile.ts'
import { sourceMapComment, type SourceMap } from '../compiler/source-map.ts'
import { SourceFile } from '../compiler/source.ts'

export interface BuildOptions {
  /** Write the `.js` files here, keeping the folder structure; by default they go next to the sources. */
  outDir?: string
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean
  /** Generate outputs. Defaults to `true`. */
  emit?: boolean
  /** Write a `.d.ts` next to each `.js`, for TypeScript code. Defaults to `typeCheck`. */
  declarations?: boolean
  strictSharedAccess?: boolean | undefined
  /** Markup and components for every file; by default as its package.json says (config.ts). */
  markup?: Markup
  /** Write a source map next to each `.js`, `app.js.map`. Defaults to `true`. */
  sourceMap?: boolean
  /** Write stylesheet sidecars and link to them in the emitted JS. */
  css?: boolean
  explain?: (
    file: SourceFile,
    decision: Parameters<NonNullable<CoreCompileOptions['explain']>>[0],
  ) => void
}

export interface BuildOutput {
  /** Absolute path of the `.rk` file. */
  source: string
  /** Absolute path of its `.js` file. */
  output: string
  code: string
  /** Its `.d.ts` file, when declarations are written. */
  declarations?: { output: string; code: string }
  css?: { output: string; code: string }
  /** FlatBuffers schemas for the root types this module shares. */
  schemas?: { output: string; code: string }[]
  /** Its worker module, `.worker.js`, when it has `go`. */
  worker?: { output: string; code: string }
  /** The source maps of the module and of its worker module, `.js.map`, unless turned off. */
  maps?: { output: string; code: string }[]
}

/** The errors or the warnings of a file. */
export interface BuildError {
  file: SourceFile
  diagnostics: Diagnostic[]
}

export interface BuildResult {
  /** Empty when there are errors or emission is disabled. */
  outputs: BuildOutput[]
  errors: BuildError[]
  /** Warnings do not stop the build. */
  warnings: BuildError[]
}

/**
 * Compiles `.rk` files and directories (recursively), together with every `.rk` file they
 * import, since the generated imports refer to the `.js` files of those modules.
 */
export function build(entries: readonly string[], options: BuildOptions = {}): BuildResult {
  const directories = entries
    .map((entry) => resolve(entry))
    .filter((path) => statSync(path).isDirectory())
  const queue = [
    ...new Set(
      entries.flatMap((entry) => {
        const path = resolve(entry)

        return directories.includes(path) ? findRookFiles(path) : [path]
      }),
    ),
  ]
  const seen = new Set(queue)
  const typeCheck = options.typeCheck ?? true
  const declarations = options.emit !== false && typeCheck && (options.declarations ?? true)
  const compiled: {
    source: string
    code: string
    declarations: string | undefined
    css: string | undefined
    worker: string | undefined
    schemas: FlatBufferSchema[] | undefined
    map: SourceMap | undefined
    workerMap: SourceMap | undefined
  }[] = []
  const errors: BuildError[] = []
  const warnings: BuildError[] = []

  for (let i = 0; i < queue.length; i++) {
    const source = queue[i]!
    const text = readFileSync(source, 'utf8')
    const report = options.explain
    const sourceFile = report && new SourceFile(displayPath(source), text)
    const result = compile(text, {
      filename: source,
      typeCheck,
      emit: options.emit,
      declarations,
      schemas: options.emit !== false && typeCheck,
      strictSharedAccess: options.strictSharedAccess,
      markup: options.markup,
      explain: report && sourceFile ? (decision) => report(sourceFile, decision) : undefined,
      css: options.css
        ? { link: `./${encodeURIComponent(basename(source, '.rk'))}.css` }
        : undefined,
    })

    if (result.warnings.length > 0) {
      warnings.push({
        file: new SourceFile(displayPath(source), text),
        diagnostics: result.warnings,
      })
    }

    if (result.diagnostics.length > 0) {
      errors.push({
        file: new SourceFile(displayPath(source), text),
        diagnostics: result.diagnostics,
      })
    } else if (options.emit !== false) {
      compiled.push({
        source,
        code: result.code,
        declarations: result.declarations,
        schemas: result.schemas,
        css: result.css,
        worker: result.worker,
        map: result.map,
        workerMap: result.workerMap,
      })
    }

    for (const specifier of result.dependencies) {
      // A missing module is reported by the type checker.
      if (!specifier.endsWith('.rk')) continue

      const dependency =
        options.emit === false
          ? resolveRookModule(source, specifier)
          : resolve(dirname(source), specifier)

      if (dependency?.endsWith('.rk') && !seen.has(dependency) && existsSync(dependency)) {
        seen.add(dependency)
        queue.push(dependency)
      }
    }
  }

  if (errors.length > 0 || options.emit === false) return { outputs: [], errors, warnings }

  // The output keeps the folder structure below the given directories and all the files.
  const root = commonDirectory(queue, directories)
  const outputs = compiled.map((each): BuildOutput => {
    const { source, declarations: types } = each
    const target = options.outDir ? join(resolve(options.outDir), relative(root, source)) : source
    const base = target.replace(/\.rk$/, '')
    const maps: { output: string; code: string }[] = []
    // The code ends with where its map is, and the map says where the source is, from there.
    const mapped = (code: string, output: string, map: SourceMap | undefined) => {
      if (options.sourceMap === false || map === undefined) return code

      const sources = [relative(dirname(output), source).split(sep).join('/')]

      maps.push({
        output: `${output}.map`,
        code: JSON.stringify({ ...map, file: basename(output), sources }),
      })

      return `${code}${sourceMapComment(`${basename(output)}.map`)}`
    }
    const code = mapped(each.code, `${base}.js`, each.map)
    const worker =
      each.worker === undefined
        ? undefined
        : mapped(each.worker, `${base}.worker.js`, each.workerMap)

    return {
      source,
      output: `${base}.js`,
      code,
      ...(each.css === undefined ? {} : { css: { output: `${base}.css`, code: each.css } }),
      ...(types === undefined ? {} : { declarations: { output: `${base}.d.ts`, code: types } }),
      ...(worker === undefined ? {} : { worker: { output: `${base}.worker.js`, code: worker } }),
      ...(maps.length > 0 ? { maps } : {}),
      ...(each.schemas?.length && {
        schemas: each.schemas.map(({ name, code }) => ({ output: `${base}.${name}.fbs`, code })),
      }),
    }
  })

  return { outputs, errors, warnings }
}

/** The `.rk` files in a directory and its subdirectories, except `node_modules` and hidden ones. */
export function findRookFiles(directory: string): string[] {
  const files: string[] = []
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )

  for (const entry of entries) {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        files.push(...findRookFiles(path))
      }
    } else if (entry.name.endsWith('.rk')) {
      files.push(path)
    }
  }

  return files
}

/** The deepest directory that contains all the files and directories. */
function commonDirectory(files: readonly string[], directories: readonly string[]): string {
  const inside = (path: string, directory: string) => path.startsWith(directory + sep)
  let directory = directories[0] ?? dirname(files[0] ?? process.cwd())

  while (
    !files.every((file) => inside(file, directory)) ||
    !directories.every((other) => other === directory || inside(other, directory))
  ) {
    const parent = dirname(directory)

    if (parent === directory) break
    directory = parent
  }

  return directory
}

/** A path for messages: relative to the current directory when it is inside it. */
export function displayPath(path: string): string {
  const fromCwd = relative(process.cwd(), path)

  return fromCwd.startsWith('..') ? path : fromCwd
}
