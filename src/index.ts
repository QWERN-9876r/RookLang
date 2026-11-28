import { importCompletions } from './auto-import.ts';
import {
  compileModule,
  workerUrl,
  type CompileResult,
  type CoreCompileOptions,
  type Markup,
} from './compile.ts';
import { completeModule, type CompletionList } from './completion.ts';
import { markupFor } from './config.ts';
import { loadModuleExports } from './modules.ts';
import { navigateModule, type NavigationResult } from './navigation.ts';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { importDeclarations, libraryFor } from './typescript/importer.ts';

export { importFixes, type ImportFix } from './auto-import.ts';
export type { CompileResult } from './compile.ts';
export type { Completion, CompletionList, TextEdit } from './completion.ts';
export type { Diagnostic } from './diagnostics.ts';
export type { EditorLocation, NavigationResult } from './navigation.ts';
export { formatDiagnostic } from './diagnostics.ts';
export { SourceFile } from './source.ts';

export interface CompileOptions {
  /** Path of the source file; needed to check the types of imports. */
  filename?: string;
  /**
   * Replace `.rk` with `.js` in relative import paths, for output written next to the sources.
   * Defaults to `true`.
   */
  rewriteImports?: boolean;
  /** Check types before generating code. Defaults to `true`. */
  typeCheck?: boolean;
  /** Generate code and declarations. Defaults to `true`. */
  emit?: boolean;
  /** Also print a TypeScript declaration file (`.d.ts`); needs type checking. */
  declarations?: boolean;
  /** Where the worker module of `go` is, relative to the module; see workerUrl() in compile.ts. */
  workerUrl?: string;
  /** A module that a worker of Node or Bun imports first, to load `.rk` files (vite.ts, bun.ts). */
  nodeLoader?: string;
  /** Markup and components; by default as the package.json of the file says (src/config.ts). */
  markup?: Markup;
  /** Import the runtime from "rooklang/runtime", the default, or put it into the module. */
  runtime?: 'import' | 'inline';
}

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  const { filename } = options;
  const rewriteImports = options.rewriteImports ?? true;

  const markup = options.markup ?? markupFor(filename);

  return compileModule(source, {
    ...filesOf(filename, options.typeCheck ?? true, options.markup),
    markup,
    rewriteImports,
    workerUrl: options.workerUrl ?? workerUrl(filename ?? 'main.rk', rewriteImports),
    nodeLoader: options.nodeLoader,
    typeCheck: options.typeCheck ?? true,
    emit: options.emit,
    declarations: options.declarations ?? false,
    runtime: options.runtime,
    sourceName: filename === undefined ? undefined : basename(filename),
  });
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
  const { filename } = options;
  const list = completeModule(source, offset, {
    ...filesOf(filename, true, options.markup),
    markup: options.markup ?? markupFor(filename),
  });

  if (filename === undefined) return list;

  return { ...list, items: [...list.items, ...importCompletions(source, filename, list)] };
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
  );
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
  };
}

/** A file next to `filename`, or null if it cannot be read. */
function readNear(filename: string, specifier: string): string | null {
  try {
    return readFileSync(resolve(dirname(filename), specifier), 'utf8');
  } catch {
    return null;
  }
}
