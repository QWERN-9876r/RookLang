import { dirname } from 'node:path'
import type * as TS from 'typescript'
import type { ImportResult, Library } from '../../compiler/checker/checker.ts'
import { TypeConverter, type SharedTypes } from './convert.ts'
import { TypeScriptInputs, type FileSnapshot } from './files.ts'
import { LibraryTypes } from './library.ts'

const TYPESCRIPT_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts', '.ts', '.mts', '.cts', '.tsx']

/** Owns a TypeScript program and its converted types for one set of resolution options. */
export class TypeScriptProject {
  private inputs = new TypeScriptInputs()
  private readonly roots = new Set<string>()
  private readonly imports = new Map<string, ImportResult>()
  private readonly shared: SharedTypes = new Map()
  private current:
    { program: TS.Program; converter: TypeConverter; library: LibraryTypes } | undefined
  private stale = true
  revision: object = {}

  private readonly ts: typeof TS
  private readonly options: TS.CompilerOptions

  constructor(ts: typeof TS, options: TS.CompilerOptions) {
    this.ts = ts
    this.options = options
  }

  refresh(snapshot: FileSnapshot): void {
    if (this.inputs.unchanged(snapshot)) return

    // A changed file or resolution can also change types defined in files that were untouched.
    this.inputs = new TypeScriptInputs()
    this.roots.clear()
    this.imports.clear()
    this.shared.clear()
    this.current = undefined
    this.stale = true
    this.revision = {}
  }

  import(fromFile: string, specifier: string, snapshot: FileSnapshot): ImportResult {
    const key = `${dirname(fromFile)}\0${specifier}`

    if (this.imports.has(key)) return this.imports.get(key)

    const result = this.resolve(fromFile, specifier, snapshot)

    this.imports.set(key, result)

    return result
  }

  library(snapshot: FileSnapshot): Library {
    const current = () => this.program(snapshot).library

    return {
      value: (name) => current().value(name),
      type: (name) => current().type(name),
      primitive: (kind) => current().primitive(kind),
      array: (element) => current().array(element),
      element: (tag, svg) => current().element(tag, svg),
      event: (name) => current().event(name),
      names: (of) => current().names(of),
    }
  }

  private resolve(fromFile: string, specifier: string, snapshot: FileSnapshot): ImportResult {
    const ts = this.ts
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      fromFile,
      this.options,
      this.inputs.system(ts, snapshot),
    )

    if (resolvedModule) {
      const file = resolvedModule.resolvedFileName

      if (!TYPESCRIPT_EXTENSIONS.some((extension) => file.endsWith(extension))) return undefined
      if (!this.roots.has(file)) {
        this.roots.add(file)
        this.stale = true
      }

      const { program, converter } = this.program(snapshot)
      const source = program.getSourceFile(file)
      const module = source && program.getTypeChecker().getSymbolAtLocation(source)

      if (module) return { exports: converter.moduleExports(module) }
    }

    // Some packages declare modules through an ambient declaration rather than a resolved file.
    const { program, converter } = this.program(snapshot)
    const name = JSON.stringify(specifier)
    const ambient = program
      .getTypeChecker()
      .getAmbientModules()
      .find((module) => module.name === name)

    return ambient ? { exports: converter.moduleExports(ambient) } : undefined
  }

  private program(snapshot: FileSnapshot) {
    if (this.stale || !this.current) {
      const { ts, options } = this
      const { fileExists, readFile, directoryExists } = this.inputs.system(ts, snapshot)
      const host = Object.assign(ts.createCompilerHost(options), {
        fileExists,
        readFile,
        directoryExists,
      })
      const program = ts.createProgram({
        // A root is needed even when only library or ambient types are used.
        rootNames: [ts.getDefaultLibFilePath(options), ...this.roots],
        options,
        host,
        ...(this.current ? { oldProgram: this.current.program } : {}),
      })
      const converter = new TypeConverter(ts, program, this.shared)

      this.current = { program, converter, library: new LibraryTypes(ts, program, converter) }
      this.stale = false
    }

    return this.current
  }
}
