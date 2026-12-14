import { importCompletions } from './auto-import.ts'
import {
  compileModule,
  workerUrl,
  type CompileResult,
  type CoreCompileOptions,
  type Markup,
} from './compile.ts'
import { completeModule, type CompletionList } from './completion.ts'
import { markupFor, packageSettingsFor } from './config.ts'
import { editorModuleLoader, loadModuleExports } from './modules.ts'
import { navigateModule, type EditorLocation, type NavigationResult } from './navigation.ts'
import { referenceSearch, type ReferenceOptions, type ReferenceLocation } from './references.ts'
import { signatureHelpModule, type SignatureHelp } from './signature-help.ts'
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { importDeclarations, libraryFor } from './typescript/importer.ts'

export { format } from './format.ts'
export { importFixes, type ImportFix } from './auto-import.ts'
export type { CompileResult } from './compile.ts'
export type { Completion, CompletionList, TextEdit } from './completion.ts'
export type { Diagnostic } from './diagnostics.ts'
export type { ReferenceOptions, ReferenceLocation } from './references.ts'
export type { SignatureHelp } from './signature-help.ts'
export type { EditorLocation, NavigationResult } from './navigation.ts'
export { formatDiagnostic } from './diagnostics.ts'
export { SourceFile } from './source.ts'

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
  /** Markup and components; by default as the package.json of the file says (src/config.ts). */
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
  const { filename } = options
  const rewriteImports = options.rewriteImports ?? true

  const settings = packageSettingsFor(filename)
  const markup = options.markup ?? settings.markup

  return compileModule(source, {
    ...filesOf(filename, options.typeCheck ?? true, options.markup),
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

/**
 * What can be written at `offset` in a module, for editors: names, members, types, tags and
 * attributes, and after them the names that other modules of the package export, with the imports
 * they need. The imports are read from disk, like those of `compile`.
 */
export function complete(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): CompletionList {
  const { filename } = options
  const list = completeModule(source, offset, {
    ...filesOf(filename, true, options.markup),
    markup: options.markup ?? markupFor(filename),
  })

  if (filename === undefined) return list

  return { ...list, items: [...list.items, ...importCompletions(source, filename, list)] }
}

/** The type and definition of the symbol at an editor offset. */
export function navigate(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): NavigationResult | null {
  return navigateModule(
    source,
    offset,
    {
      ...filesOf(options.filename, true, options.markup),
      markup: options.markup ?? markupFor(options.filename),
    },
    options.filename,
    options.markup,
  )
}

export function references(
  source: string,
  offset: number,
  options: ReferenceOptions = {},
): ReferenceLocation[] {
  return referenceSearch(source, offset, options, referenceOptions(source, options))
}

export function rename(
  source: string,
  offset: number,
  newName: string,
  options: ReferenceOptions = {},
): (EditorLocation & { newText: string })[] {
  return referenceSearch(source, offset, options, referenceOptions(source, options), newName).map(
    ({ filename, start, end, replacement }) => ({
      filename,
      start,
      end,
      newText: replacement ?? newName,
    }),
  )
}

function referenceOptions(source: string, options: ReferenceOptions) {
  const documents = new Map(options.documents)

  if (options.filename) documents.set(resolve(options.filename), source)

  const load = editorModuleLoader(documents)

  return (file: string | undefined): CoreCompileOptions => {
    const core = editorOptions(file, options.markup)

    return file
      ? { ...core, importModule: (specifier) => load(file, specifier, options.markup) }
      : core
  }
}

export function signatureHelp(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): SignatureHelp | null {
  return signatureHelpModule(
    source,
    offset,
    editorOptions(options.filename, options.markup),
    options.filename,
  )
}

function editorOptions(
  filename: string | undefined,
  markup: Markup | undefined,
): CoreCompileOptions {
  return { ...filesOf(filename, true, markup), markup: markup ?? markupFor(filename) }
}

/** Reading what a module imports: other modules, declarations, CSS modules and the library. */
function filesOf(
  filename: string | undefined,
  typeCheck: boolean,
  markup: Markup | undefined,
): Pick<CoreCompileOptions, 'importModule' | 'importDeclarations' | 'readStyleModule' | 'library'> {
  return {
    importModule: filename
      ? (specifier: string) => loadModuleExports(filename, specifier, markup)
      : undefined,
    importDeclarations: filename
      ? (specifier: string) => importDeclarations(filename, specifier)
      : undefined,
    readStyleModule: filename ? (specifier: string) => readNear(filename, specifier) : undefined,
    // Without a file name, `@types` packages are looked up from the current directory.
    library: typeCheck ? libraryFor(filename ?? join(process.cwd(), 'main.rk')) : undefined,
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
