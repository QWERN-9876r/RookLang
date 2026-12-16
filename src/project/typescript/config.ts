import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type * as TS from 'typescript'
import { TypeScriptInputs, type FileSnapshot } from './files.ts'

interface Configuration {
  options: TS.CompilerOptions
  inputs: TypeScriptInputs
}

/** Resolves only the TypeScript settings used by the Rook type provider. */
export class TypeScriptConfigurations {
  private readonly parsed = new Map<string, Configuration>()

  forDirectory(ts: typeof TS, directory: string, snapshot: FileSnapshot) {
    const path = ts.findConfigFile(directory, (file) => snapshot.file(file) !== null)
    const configured = path === undefined ? {} : this.read(ts, path, snapshot)
    const typeRoots = configured.typeRoots ?? defaultTypeRoots(directory, snapshot)

    const options: TS.CompilerOptions = {
      target: ts.ScriptTarget.ES2025,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      esModuleInterop: true,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      ...configured,
      typeRoots,
      // TypeScript 6 does not include global types automatically.
      types: configured.types ?? typePackages(typeRoots),
    }

    return { key: JSON.stringify([path ?? null, typeRoots]), options }
  }

  private read(ts: typeof TS, path: string, snapshot: FileSnapshot): TS.CompilerOptions {
    const cached = this.parsed.get(path)

    if (cached?.inputs.unchanged(snapshot)) return cached.options

    const inputs = new TypeScriptInputs()
    const system = inputs.system(ts, snapshot)
    const source = ts.readJsonConfigFile(path, system.readFile)
    // Rook supplies its own roots, but TypeScript resolves settings inherited through extends.
    const parsed = ts.parseJsonSourceFileConfigFileContent(
      source,
      { ...system, readDirectory: () => [] },
      dirname(path),
      {},
      path,
    ).options
    const options: TS.CompilerOptions = {
      ...(parsed.paths && { paths: parsed.paths }),
      ...(typeof parsed.pathsBasePath === 'string' && { pathsBasePath: parsed.pathsBasePath }),
      ...(parsed.baseUrl && { baseUrl: parsed.baseUrl }),
      ...(parsed.typeRoots && { typeRoots: parsed.typeRoots }),
      ...(parsed.types && { types: parsed.types }),
    }

    this.parsed.set(path, { inputs, options })

    return options
  }
}

function defaultTypeRoots(directory: string, snapshot: FileSnapshot): string[] {
  const roots: string[] = []

  for (let dir = directory; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', '@types')

    if (snapshot.directory(path)) roots.push(path)
    if (dirname(dir) === dir) return roots
  }
}

function typePackages(roots: string[]): string[] {
  const names = new Set<string>()

  for (const root of roots) {
    try {
      for (const name of readdirSync(root).sort()) {
        if (!name.startsWith('.')) names.add(name)
      }
    } catch {
      // A configured type root can be absent.
    }
  }

  return [...names]
}
