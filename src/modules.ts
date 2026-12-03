import { readFileSync, statSync } from 'node:fs'
import { resolveRookModule } from './aliases.ts'
import { check, type ImportResult, type ModuleExports } from './checker/checker.ts'
import type { Markup } from './compile.ts'
import { markupFor } from './config.ts'
import { parse } from './parser/parser.ts'
import { importDeclarations, libraryFor } from './typescript/importer.ts'

/** Exports of checked modules, by path; reused while the file does not change. */
function moduleLoader(documents?: ReadonlyMap<string, string>) {
  return {
    documents,
    cache: new Map<string, { version: string; exports: ModuleExports }>(),
    loading: new Set<string>(),
  }
}

const disk = moduleLoader()

export function editorModuleLoader(documents: ReadonlyMap<string, string>) {
  const state = moduleLoader(documents)

  return (fromFile: string, specifier: string, markup: Markup | undefined): ImportResult =>
    loadModuleExports(fromFile, specifier, markup, state)
}

/** An imported module's public types may depend on other files changed in a Vite session. */
export function clearModuleExports(): void {
  disk.cache.clear()
}

/** Finds the types exported by a `.rk` module imported from the file `fromFile`. */
export function loadModuleExports(
  fromFile: string,
  specifier: string,
  markup?: Markup,
  state = disk,
): ImportResult {
  // A relative path, or an alias of package.json or tsconfig.json (aliases.ts).
  const path = specifier.endsWith('.rk') ? resolveRookModule(fromFile, specifier) : null

  if (path === null) return undefined

  // An explicit CLI or Vite setting applies to dependencies; otherwise each uses its package.
  const { cache, loading, documents } = state
  const source = documents?.get(path)
  const mode = markup ?? markupFor(path)
  let version: string

  try {
    const stats = source === undefined ? statSync(path) : undefined

    version = `${stats?.mtimeMs}:${stats?.size}:${mode}`
  } catch {
    return { error: `cannot find module "${specifier}"` }
  }

  const cached = cache.get(path)

  if (cached?.version === version) return { exports: cached.exports }

  // An import cycle: the module is being checked further up the chain, so it is untyped here.
  if (loading.has(path)) return undefined
  loading.add(path)
  try {
    const { program, diagnostics } = parse(source ?? readFileSync(path, 'utf8'), {
      markup: mode,
    })

    // Syntax errors in the imported module are reported when that module itself is compiled.
    if (diagnostics.length > 0) return undefined

    const { exports } = check(program, {
      importModule: (next) => loadModuleExports(path, next, markup, state),
      importDeclarations: (next) => importDeclarations(path, next),
      library: libraryFor(path),
      server: mode === 'html',
    })

    cache.set(path, { version, exports })

    return { exports }
  } finally {
    loading.delete(path)
  }
}
