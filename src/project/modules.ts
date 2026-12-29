import { readFileSync } from 'node:fs'
import { resolveSource } from './aliases.ts'
import { check, type ImportResult, type ModuleExports } from '../compiler/checker/checker.ts'
import type { Markup } from '../compiler/compile.ts'
import { markupFor } from './config.ts'
import { fileVersion } from './file-version.ts'
import { parse } from '../compiler/parser/parser.ts'
import { declarationRequest, type DeclarationRequest } from './typescript/importer.ts'

interface CheckedModule {
  path: string
  version: string
  typesRevision?: object | undefined
  exports: ModuleExports | undefined
  imports: ReadonlyMap<string, Lookup>
  reusable: boolean
}

type Lookup = CheckedModule | { error: string } | 'unresolved' | 'missing' | 'cycle'

export type ModuleLoader = (
  fromFile: string,
  specifier: string,
  markup: Markup | undefined,
) => ImportResult

const disk = new Map<string, CheckedModule>()

/** Reuses disk results across operations and validates each dependency once per operation. */
export function diskModuleLoader(types = declarationRequest()) {
  return moduleLoader(disk, types)
}

/** A snapshot of open documents, with its own results for both open and on-disk files. */
export function editorModuleLoader(documents: ReadonlyMap<string, string>) {
  return moduleLoader(new Map(), declarationRequest(), new Map(documents))
}

function moduleLoader(
  cache: Map<string, CheckedModule>,
  types: DeclarationRequest,
  documents?: ReadonlyMap<string, string>,
): ModuleLoader {
  const loaded = new Map<string, Lookup>()
  const loading = new Set<string>()

  function lookup(fromFile: string, specifier: string, markup: Markup | undefined): Lookup {
    const path = resolveSource(fromFile, specifier)

    if (path === null) return 'unresolved'
    if (typeof path !== 'string') return path

    // An override applies throughout the import graph. Without one, each module has its own mode.
    const key = `${path}\0${markup}`
    const previous = loaded.get(key)

    if (previous !== undefined) return previous
    if (loading.has(key)) return 'cycle'

    const source = documents?.get(path)
    const mode = markup ?? markupFor(path)
    const version = source === undefined ? fileVersion(path) : 'editor'

    if (version === null) {
      cache.delete(key)
      loaded.set(key, 'missing')

      return 'missing'
    }

    const revision = `${version}:${mode}`
    const declarations = types(path)

    loading.add(key)
    try {
      const cached = cache.get(key)

      // An unchanged importer can still have different exports when a dependency is edited,
      // deleted, created or resolved through a different alias.
      if (
        cached?.version === revision &&
        cached.typesRevision === declarations.revision &&
        [...cached.imports].every(([name, dependency]) => lookup(path, name, markup) === dependency)
      ) {
        loaded.set(key, cached)

        return cached
      }

      cache.delete(key)

      const entry = readModule(path, source, mode, revision, declarations, (name) =>
        lookup(path, name, markup),
      )

      loaded.set(key, entry)
      // Cycle cutoffs depend on which file the operation reached first.
      if (typeof entry === 'object' && 'reusable' in entry && entry.reusable) cache.set(key, entry)

      return entry
    } finally {
      loading.delete(key)
    }
  }

  return (fromFile: string, specifier: string, markup: Markup | undefined): ImportResult =>
    resultOf(lookup(fromFile, specifier, markup), specifier)
}

function readModule(
  path: string,
  source: string | undefined,
  mode: Markup,
  version: string,
  declarations: ReturnType<DeclarationRequest>,
  resolveImport: (specifier: string) => Lookup,
): CheckedModule | 'missing' {
  let text: string

  try {
    text = source ?? readFileSync(path, 'utf8')
  } catch {
    return 'missing'
  }

  const { program, diagnostics } = parse(text, { markup: mode })
  const imports = new Map<string, Lookup>()

  // Report syntax errors when compiling the imported file itself.
  const { revision: typesRevision } = declarations

  if (diagnostics.length > 0)
    return { path, version, typesRevision, exports: undefined, imports, reusable: true }

  const { exports } = check(program, {
    importModule: (specifier) => {
      const dependency = resolveImport(specifier)

      imports.set(specifier, dependency)

      return resultOf(dependency, specifier)
    },
    importDeclarations: declarations.import,
    library: declarations.library,
    server: mode === 'html',
  })
  const reusable = [...imports.values()].every(
    (dependency) =>
      dependency !== 'cycle' &&
      (typeof dependency !== 'object' || ('reusable' in dependency && dependency.reusable)),
  )

  return { path, version, typesRevision, exports, imports, reusable }
}

function resultOf(module: Lookup, specifier: string): ImportResult {
  if (module === 'unresolved' && !specifier.endsWith('.rk')) return undefined
  if (module === 'unresolved' && specifier.startsWith('#'))
    return { error: `cannot resolve "${specifier}": check imports in package.json` }
  if (module === 'unresolved')
    return {
      error: `cannot resolve "${specifier}": check the package name and its exports or configure a path alias`,
    }
  if (typeof module === 'object' && 'error' in module) return module
  if (typeof module === 'object' && !module.exports)
    return { error: `cannot read exports of "${specifier}": fix the syntax errors in the module` }
  if (module === 'missing') return { error: `cannot find module "${specifier}"` }

  return typeof module === 'object' && module.exports
    ? { exports: module.exports, path: module.path }
    : undefined
}
