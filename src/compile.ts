import type * as ast from './ast.ts'
import { inferContext } from './context-needs.ts'
import {
  check,
  type CheckOptions,
  type ImportResult,
  type Library,
  type ModuleExports,
} from './checker/checker.ts'
import { property, STRING, type Type } from './checker/types.ts'
import type { TypeValues } from './checker/type-values.ts'
import type { JsOptions, ImportedDecorator } from './codegen/options.ts'
import type { ImportedComponent } from './codegen/imported.ts'
import { generateJs } from './codegen/js.ts'
import { workerComments } from './codegen/comments.ts'
import type { RuntimeMode } from './codegen/runtime.ts'
import { printDeclarations } from './declarations.ts'
import type { Diagnostic } from './diagnostics.ts'
import { flatBufferSchemas, type FlatBufferSchema } from './flatbuffer-schema.ts'
import { goroutines, goTarget, workerProgram } from './goroutines.ts'
import { withoutMarks, type SourceMap } from './source-map.ts'
import { parse } from './parser/parser.ts'
import { isStyleModule, styleModule, unusedClasses, type StyleModule } from './style-modules.ts'
import { reexportedNames } from './reexports.ts'
import { snapshotGoroutines } from './struct-snapshots.ts'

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
  /** Markup and components; read unless false (the entries decide it, see src/config.ts). */
  markup?: Markup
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
   * without imports (src/codegen/runtime.ts).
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

/**
 * Where the worker module of a module is: a `.worker.js` next to its `.js`, or, where `.rk`
 * files are imported as they are (`rook run`), the module itself with `?goroutines`. Vite drops
 * the query of a worker's URL, so its plugin gives another path (vite.ts).
 */
export function workerUrl(file: string, rewriteImports: boolean): string {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.rk$/, '')

  return rewriteImports ? `./${base}.worker.js` : `./${base}.rk?goroutines`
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
  const { program, comments, diagnostics } = parse(source, {
    markup: options.markup ?? true,
  })

  const warnings: Diagnostic[] = []

  if (diagnostics.length > 0) return { code: '', diagnostics, warnings, dependencies: [] }

  const dependencies = localImports(
    program,
    options.emit === false || options.emit === 'declarations',
  )
  const { styleModules, problems, checkOptions } = prepareCheck(program, options)

  if (problems.length > 0) return { code: '', diagnostics: problems, warnings, dependencies }

  let types: WeakMap<ast.Expression, Type> | undefined
  let typeValues: TypeValues | undefined
  let declarations: string | undefined
  // Without the checker, only the data classes that the module declares are known.
  let dataClasses: ReadonlySet<string> = new Set(
    program.body.flatMap((each) =>
      each.kind === 'ClassDeclaration' && each.data ? [each.name.name] : [],
    ),
  )

  if (options.typeCheck ?? true) {
    const checked = check(program, checkOptions)

    warnings.push(...checked.warnings, ...unusedStyleClasses(program, styleModules))
    warnings.sort((a, b) => a.start - b.start)
    if (checked.diagnostics.length > 0) {
      return { code: '', diagnostics: checked.diagnostics, warnings, dependencies }
    }

    types = checked.types
    typeValues = checked.typeValues
    dataClasses = checked.dataClasses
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

  const snapshots = snapshotGoroutines(program)
  const rewriteImports = options.rewriteImports ?? true
  const jsOptions = {
    source,
    rewriteImports,
    types,
    typeValues,
    styleModules,
    css: options.css,
    explain: options.explain,
    runtime: options.runtime,
    trace: options.trace,
    traceFile: options.traceFile,
    profileFile: options.runtime === 'inline' ? undefined : options.profileFile,
    dataClasses: new Set([...dataClasses, ...snapshots.factories]),
    snapshots,
    server: options.markup === 'html',
    ...importedCode(program, options.importModule),
    reexports: reexportedNames(program, options.importModule),
  }
  const sourceName = options.sourceName ?? 'main.rk'
  const generated = generateJs(
    program,
    {
      ...jsOptions,
      goroutines: {
        workerUrl: options.workerUrl ?? workerUrl('main.rk', rewriteImports),
        nodeLoader: options.nodeLoader,
      },
    },
    comments,
  )
  const main = withoutMarks(generated, source, sourceName)
  const targets = [...new Set(goroutines(program).flatMap((node) => goTarget(program, node) ?? []))]
  const workerAst =
    targets.length > 0 ? workerProgram(program, targets, jsOptions.dataClasses) : undefined
  const worker = workerAst
    ? withoutMarks(
        generateJs(
          workerAst,
          { ...jsOptions, css: undefined, explain: undefined, goroutines: { targets } },
          workerComments(comments, program, workerAst, source),
          program.body[0]?.start ?? program.end,
        ),
        source,
        sourceName,
      )
    : undefined

  return {
    code: main.code,
    diagnostics: [],
    warnings,
    dependencies,
    ...(declarations ? { declarations } : {}),
    ...(options.schemas && { schemas: flatBufferSchemas(snapshots.targets, snapshots.loops) }),
    map: main.map,
    ...(generated.css === undefined ? {} : { css: generated.css }),
    ...(worker === undefined ? {} : { worker: worker.code, workerMap: worker.map }),
  }
}

/**
 * The options of the checker for a program: its imports, with the CSS modules it imports, which
 * are read and parsed here (or what is wrong with them), and the library.
 */
export function prepareCheck(
  program: ast.Program,
  options: CoreCompileOptions,
): { styleModules: Map<string, StyleModule>; problems: Diagnostic[]; checkOptions: CheckOptions } {
  const { styleModules, problems } = readStyleModules(program, options.readStyleModule)
  const { importModule, importDeclarations, library } = options
  // A CSS module has a default export: an object with a string for each of its classes.
  const importStyles = (specifier: string): ImportResult => {
    const module = styleModules.get(specifier)

    return module
      ? { exports: styleModuleExports(specifier, module) }
      : importDeclarations?.(specifier)
  }

  return {
    styleModules,
    problems,
    checkOptions: {
      ...(importModule ? { importModule } : {}),
      importDeclarations: importStyles,
      ...(library ? { library } : {}),
      ...(options.markup === 'html' ? { server: true } : {}),
      ...(options.strictSharedAccess && { strictSharedAccess: true }),
    },
  }
}

/**
 * What the module imports from other `.rk` modules for the generator: decorators, whose code is
 * inlined, components, which are called or inlined, and state, whose changes it listens to.
 */
function importedCode(
  program: ast.Program,
  importModule: CoreCompileOptions['importModule'],
): {
  decorators: Map<string, ImportedDecorator>
  components: Map<string, ImportedComponent>
  shared: Map<string, string>
} {
  const found = new Map<string, ImportedDecorator>()
  const components = new Map<string, ImportedComponent>()
  const shared = new Map<string, string>()

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !statement.source.value.endsWith('.rk')) {
      continue
    }

    const result = importModule?.(statement.source.value)
    const exports = result && 'exports' in result ? result.exports : undefined
    const decorators = exports?.decorators

    for (const specifier of statement.namedImports) {
      const component = exports?.components?.get(specifier.imported.name)

      if (exports?.shared?.has(specifier.imported.name)) {
        shared.set(specifier.local.name, specifier.imported.name)
      }

      if (component) {
        components.set(specifier.local.name, {
          node: component.node,
          inline: component.inline,
          types: component.expressionTypes,
          root: component.root ?? 'is not known in advance',
        })
      }

      const info = decorators?.get(specifier.imported.name)

      if (!info) continue
      found.set(specifier.local.name, {
        node: info.node,
        moduleNames: info.moduleNames,
        types: info.expressionTypes,
        inline: info.inline,
      })
    }
  }

  return { decorators: found, components, shared }
}

/** The CSS modules that the program imports, read and parsed, or what is wrong with them. */
function readStyleModules(
  program: ast.Program,
  read: CoreCompileOptions['readStyleModule'],
): { styleModules: Map<string, StyleModule>; problems: Diagnostic[] } {
  const styleModules = new Map<string, StyleModule>()
  const problems: Diagnostic[] = []

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !isStyleModule(statement.source.value)) continue

    const { source } = statement
    const text = read?.(source.value) ?? null
    const problem = (message: string) =>
      problems.push({ message, start: source.start, end: source.end })

    if (text === null) {
      problem(
        read
          ? `cannot read the CSS module "${source.value}"`
          : 'CSS modules need files: build the program with rook build or Vite',
      )
      continue
    }

    const module = styleModule(text)

    for (const message of module.problems) problem(`${source.value}: ${message}`)
    styleModules.set(source.value, module)
  }

  return { styleModules, problems }
}

function styleModuleExports(specifier: string, module: StyleModule): ModuleExports {
  const members = new Map([...module.classes.keys()].map((name) => [name, property(STRING)]))
  const name = specifier.split('/').at(-1)!

  return {
    values: new Map([['default', { kind: 'object', name, members, call: null }]]),
    types: new Map(),
  }
}

function unusedStyleClasses(
  program: ast.Program,
  styleModules: ReadonlyMap<string, StyleModule>,
): Diagnostic[] {
  const found: Diagnostic[] = []

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !statement.defaultImport) continue

    const module = styleModules.get(statement.source.value)

    if (!module) continue
    for (const name of unusedClasses(program, statement.defaultImport.name, module)) {
      found.push({
        message: `class "${name}" of ${statement.source.value} is never used`,
        start: statement.source.start,
        end: statement.source.end,
      })
    }
  }

  return found
}

function localImports(program: ast.Program, checkOnly: boolean): string[] {
  const specifiers = new Set<string>()

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' && statement.kind !== 'ExportFromDeclaration')
      continue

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
