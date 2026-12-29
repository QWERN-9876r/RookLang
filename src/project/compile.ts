import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  compileModule,
  type CompileResult,
  type CoreCompileOptions,
  type Markup,
} from '../compiler/compile.ts'
import { indexImport } from './aliases.ts'
import { packageSettingsFor } from './config.ts'
import type { WatchDependencies } from './file-version.ts'
import { diskModuleLoader, type ModuleLoader } from './modules.ts'
import { packageRoot } from './project-modules.ts'
import { workerUrl } from '../compiler/runtime-module.ts'
import { declarationRequest, type DeclarationRequest } from './typescript/importer.ts'

export interface CompileOptions {
  /** Path of the source file; needed to check the types of imports. */
  filename?: string
  /**
   * Replace `.rk` with `.js` in relative import paths, for output written next to the sources.
   * Defaults to `true`.
   */
  rewriteImports?: boolean
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean
  /** Generate code, only declarations, or neither. Defaults to `true`. */
  emit?: boolean | 'declarations'
  /** Also print a TypeScript declaration file (`.d.ts`); needs type checking. */
  declarations?: boolean
  schemas?: boolean
  strictSharedAccess?: boolean
  /** Where the worker module of `go` is, relative to the module; see workerUrl() in compile.ts. */
  workerUrl?: string
  /** A module that a worker of Node or Bun imports first, to load `.rk` files (vite.ts, bun.ts). */
  nodeLoader?: string
  /** Markup and components; by default as the package.json of the file says (src/project/config.ts). */
  markup?: Markup
  /** Emit styles separately, with an optional import or stylesheet link. */
  css?: CoreCompileOptions['css']
  explain?: CoreCompileOptions['explain']
  trace?: boolean
  /** Import the runtime from "rooklang/runtime", the default, or put it into the module. */
  runtime?: 'import' | 'inline'
}

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  return compileForBrowserDevelopment(source, options)
}

/** The development servers and development build plugin select their runtime here. */
export function compileForBrowserDevelopment(
  source: string,
  options: CompileOptions,
  profileFile?: string,
): CompileResult {
  return compileForHost(source, options, declarationRequest(), profileFile)
}

/** Reports filesystem inputs even if type errors prevent emission. */
export function compileWithDependencies(
  source: string,
  options: CompileOptions,
  report: (dependencies: WatchDependencies) => void,
): CompileResult {
  const dependencies = new Map<string, string | null>()
  const root = packageRoot(resolve(options.filename ?? 'main.rk'))

  try {
    return compileForHost(source, options, declarationRequest({ root, dependencies }))
  } finally {
    report(dependencies)
  }
}

function compileForHost(
  source: string,
  options: CompileOptions,
  types: DeclarationRequest,
  profileFile?: string,
): CompileResult {
  const { filename } = options
  const rewriteImports = options.rewriteImports ?? true

  const settings = packageSettingsFor(filename)
  const markup = options.markup ?? settings.markup

  return compileModule(source, {
    indexImport: filename ? (specifier) => indexImport(filename, specifier) : undefined,
    ...filesOf(filename, options.typeCheck ?? true, options.markup, undefined, types),
    markup,
    rewriteImports,
    workerUrl: options.workerUrl ?? workerUrl(filename ?? 'main.rk', rewriteImports),
    nodeLoader: options.nodeLoader,
    typeCheck: options.typeCheck ?? true,
    emit: options.emit,
    declarations: options.declarations ?? false,
    schemas: options.schemas,
    strictSharedAccess: options.strictSharedAccess ?? settings.strictSharedAccess,
    runtime: options.runtime,
    css: options.css,
    explain: options.explain,
    trace: options.trace,
    traceFile: options.trace ? filename : undefined,
    profileFile,
    sourceName: filename === undefined ? undefined : basename(filename),
  })
}

/** Reading what a module imports: other modules, declarations, CSS modules and the library. */
export function filesOf(
  filename: string | undefined,
  typeCheck: boolean,
  markup: Markup | undefined,
  loadModule?: ModuleLoader,
  types = declarationRequest(),
): Pick<CoreCompileOptions, 'importModule' | 'importDeclarations' | 'readStyleModule' | 'library'> {
  // Nameless inputs take library types from the current directory.
  let declarations = typeCheck ? types(filename ?? join(process.cwd(), 'main.rk')) : undefined
  const load = filename ? (loadModule ?? diskModuleLoader(types)) : undefined

  return {
    importModule:
      filename !== undefined && load !== undefined
        ? (specifier: string) => load(filename, specifier, markup)
        : undefined,
    importDeclarations: filename
      ? (specifier) => (declarations ??= types(filename)).import(specifier)
      : undefined,
    readStyleModule: filename ? (specifier: string) => readNear(filename, specifier) : undefined,
    // Without a file name, `@types` packages are looked up from the current directory.
    library: declarations?.library,
  }
}

/** A file next to `filename`, or null if it cannot be read. */
function readNear(filename: string, specifier: string): string | null {
  try {
    return readFileSync(resolve(dirname(filename), specifier), 'utf8')
  } catch {
    return null
  }
}
