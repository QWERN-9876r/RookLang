import { forEachChild } from './ast/walk.ts'
import { evaluateComptime } from './comptime.ts'
import type * as ast from './ast.ts'
import { check, type ImportResult, type Library } from './checker/checker.ts'
import type { JsOptions } from './codegen/options.ts'
import type { RuntimeMode } from './codegen/runtime.ts'
import { inferContext } from './analysis/context-needs.ts'
import { printDeclarations } from './declarations/declarations.ts'
import type { Diagnostic } from './diagnostics.ts'
import { emitJs } from './emit-js.ts'
import type { FlatBufferSchema } from './declarations/flatbuffer-schema.ts'
import { parse } from './parser/parser.ts'
import { prepareCheck, unusedStyleClasses } from './prepare-check.ts'
import type { SourceMap } from './source-map.ts'
import { isStyleModule } from './css/style-modules.ts'

/**
 * Markup and components: off, on (`true`, the DOM of the browser), or `"html"`, strings of HTML
 * and the components of the server (docs/server.md).
 */
export type Markup = boolean | 'html'

export interface CoreCompileOptions {
  /** Replace `.rk` with `.js` in relative import paths. Defaults to `true`. */
  rewriteImports?: boolean
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean
  /** Generate code, only declarations, or neither. Defaults to `true`. */
  emit?: boolean | 'declarations'
  /** Markup and components; read unless false (the entries decide it, see src/project/config.ts). */
  markup?: Markup
  /** The explicit relative source path of a directory import, if it has an index.rk. */
  indexImport?: ((specifier: string) => string | undefined) | undefined
  /** The exports of an imported `.rk` module; without it, imports are untyped (`any`). */
  importModule?: ((specifier: string) => ImportResult) | undefined
  /** The exports of other imports, from TypeScript declarations; without it, they are untyped. */
  importDeclarations?: ((specifier: string) => ImportResult) | undefined
  /** Types of the standard library and the DOM. */
  library?: Library | undefined
  /** Also write a TypeScript declaration file; needs type checking. */
  declarations?: boolean
  schemas?: boolean
  strictSharedAccess?: boolean
  css?: JsOptions['css']
  explain?: JsOptions['explain']
  /** The text of an imported CSS module, `./button.module.css`, or null if it cannot be read. */
  readStyleModule?: ((specifier: string) => string | null) | undefined
  /** Where the worker module of `go` is, relative to the module; see workerUrl(). */
  workerUrl?: string | undefined
  /** A module that a worker of Node or Bun imports first, to load `.rk` files (vite.ts, bun.ts). */
  nodeLoader?: string | undefined
  /**
   * How the code gets the runtime of Rook: `import`, the default, imports it from
   * "rooklang/runtime"; `inline` puts the parts it uses into the module, for code that runs
   * without imports (src/compiler/codegen/runtime.ts).
   */
  runtime?: RuntimeMode | undefined
  /** The name of the source in the source maps, `app.rk`. */
  sourceName?: string | undefined
  /**
   * Pass the line of each operation of goroutines and channels, and the names of the channels, to
   * the runtime for a trace listener. The event format can change between releases.
   */
  trace?: boolean | undefined
  traceFile?: string | undefined
  profileFile?: string | undefined
}

export interface CompileResult {
  /** The generated ES module; empty when there are diagnostics or emission is disabled. */
  code: string
  diagnostics: Diagnostic[]
  /** Problems that do not stop compilation, sorted by position. */
  warnings: Diagnostic[]
  /** Relative Rook and CSS imports; check-only mode also includes Rook aliases and re-exports. */
  dependencies: string[]
  /** The `.d.ts` for the module, with the `declarations` option. */
  declarations?: string
  schemas?: FlatBufferSchema[]
  css?: string
  /** Where the lines of `code` come from in the source, when there is code. */
  map?: SourceMap
  workerMap?: SourceMap
  worker?: string
}

export function compileModule(source: string, options: CoreCompileOptions = {}): CompileResult {
  const {
    program: parsed,
    comments,
    diagnostics,
  } = parse(source, {
    markup: options.markup ?? true,
  })

  let program = parsed
  const warnings: Diagnostic[] = []

  if (diagnostics.length > 0) return { code: '', diagnostics, warnings, dependencies: [] }

  const { styleModules, problems, checkOptions } = prepareCheck(program, options)

  if (problems.length > 0)
    return {
      code: '',
      diagnostics: problems,
      warnings,
      dependencies: prepareImports(program, options),
    }

  let declarations: string | undefined
  let comptime = false
  let quotes = false

  function detect(node: ast.Node): void {
    if (node.kind === 'QuoteExpression') quotes = true
    if (
      quotes ||
      node.kind === 'ComptimeExpression' ||
      (node.kind === 'DecoratorDeclaration' && node.comptime) ||
      (node.kind === 'FuncDeclaration' && (node.comptime || node.decorators?.length))
    )
      comptime = true
    if (!quotes) forEachChild(node, detect)
  }

  detect(program)

  let checked = comptime
    ? check(program, { ...checkOptions, navigationAll: true })
    : (options.typeCheck ?? true)
      ? check(program, checkOptions)
      : undefined

  if (checked?.expandedProgram) {
    program = checked.expandedProgram
    comptime = true
  }

  if (checked && options.explain) {
    for (const statement of program.body) {
      if (statement.kind !== 'ImportDeclaration' && statement.kind !== 'ExportFromDeclaration')
        continue

      const { source } = statement
      const result = options.importModule?.(source.value)

      if (result && 'exports' in result && result.path) {
        options.explain({
          start: source.start,
          message: `"${source.value}" → ${result.path} (types from Rook source)`,
        })
      }
    }
  }

  const dependencies = prepareImports(parsed, options)

  if (checked) {
    warnings.push(...checked.warnings, ...unusedStyleClasses(program, styleModules))
    warnings.sort((a, b) => a.start - b.start)
    if (checked.diagnostics.length > 0) {
      return { code: '', diagnostics: checked.diagnostics, warnings, dependencies }
    }

    if (comptime) {
      const diagnostics = evaluateComptime(
        program,
        checked.references ?? [],
        checked.extensionHelpers,
      )

      if (diagnostics.length) return { code: '', diagnostics, warnings, dependencies }
      if (quotes || checked.expandedProgram) {
        const expanded = check(program, { ...checkOptions, navigationAll: true })
        const original = new Map(
          checked.references?.map((ref) => [ref.name.start, ref.declaration.start]),
        )

        for (const ref of expanded.references ?? []) {
          const previous = original.get(ref.name.start)

          if (previous !== undefined && previous !== ref.declaration.start) {
            diagnostics.push({
              ...ref.name,
              message: 'rename the shadowing binding to preserve the quoted reference',
            })
          }
        }

        if (expanded.diagnostics.length || diagnostics.length)
          return {
            code: '',
            diagnostics: [...expanded.diagnostics, ...diagnostics],
            warnings,
            dependencies,
          }
        if (checked.exports.comptimeDecorators)
          expanded.exports.comptimeDecorators = checked.exports.comptimeDecorators
        checked = expanded
      }
    }

    if (options.emit === 'declarations' || (options.emit !== false && options.declarations))
      declarations = printDeclarations(
        program,
        checked,
        options.rewriteImports,
        options.importModule,
      )
  } else inferContext(program, checkOptions.importModule)

  if (options.emit === false || options.emit === 'declarations') {
    return {
      code: '',
      diagnostics: [],
      warnings,
      dependencies,
      ...(declarations && { declarations }),
    }
  }

  const { code, ...artifacts } = emitJs(program, comments, source, options, styleModules, checked)

  return {
    code,
    diagnostics: [],
    warnings,
    dependencies,
    ...(declarations ? { declarations } : {}),
    ...artifacts,
  }
}

/** Keep the written specifier for diagnostics, then use explicit paths for JS and declarations. */
function prepareImports(program: ast.Program, options: CoreCompileOptions): string[] {
  const checkOnly = options.emit === false || options.emit === 'declarations'
  const specifiers = new Set<string>()

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' && statement.kind !== 'ExportFromDeclaration')
      continue

    const expanded = options.indexImport?.(statement.source.value)

    if (expanded)
      statement.source = { ...statement.source, value: expanded, raw: JSON.stringify(expanded) }

    const path = statement.source.value

    if (
      (checkOnly && path.endsWith('.rk')) ||
      (/^\.{1,2}\//.test(path) && (path.endsWith('.rk') || isStyleModule(path)))
    ) {
      specifiers.add(path)
    }
  }

  return [...specifiers]
}
