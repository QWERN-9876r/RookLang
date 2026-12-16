import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import type * as TS from 'typescript'
import type { ImportResult, Library } from '../../compiler/checker/checker.ts'
import { TypeScriptConfigurations } from './config.ts'
import { FileSnapshot, type WatchInputs } from './files.ts'
import { TypeScriptProject } from './project.ts'

interface DeclarationContext {
  revision?: object
  import: (specifier: string) => ImportResult
  library?: Library
}

export type DeclarationRequest = (filename: string) => DeclarationContext

const UNTYPED: DeclarationContext = { import: () => undefined }

/** Loads TypeScript on demand and shares programs only when their resolution options agree. */
export class DeclarationImporter {
  private ts: typeof TS | null | undefined
  private readonly configurations = new TypeScriptConfigurations()
  private readonly projects = new Map<string, { signature: string; project: TypeScriptProject }>()

  request(watch?: WatchInputs): DeclarationRequest {
    const snapshot = new FileSnapshot(watch)
    const prepared = new Set<TypeScriptProject>()
    const byDirectory = new Map<string, TypeScriptProject>()

    return (filename) => {
      const ts = this.loadTypeScript()

      if (!ts) return UNTYPED
      if (watch) snapshot.ignoreCompilerDirectory(dirname(dirname(ts.getDefaultLibFilePath({}))))

      const fromFile = resolve(filename)
      const directory = dirname(fromFile)
      let project = byDirectory.get(directory)

      if (!project) {
        const { key, options } = this.configurations.forDirectory(ts, directory, snapshot)
        const signature = JSON.stringify(options)
        const cached = this.projects.get(key)

        if (cached?.signature === signature) project = cached.project
        else {
          // An import crossing equivalent configs should still see the same nominal classes.
          const matching = [...this.projects.values()].find(
            (entry) => entry.signature === signature,
          )

          project = matching?.project ?? new TypeScriptProject(ts, options)
          this.projects.set(key, { signature, project })
        }

        byDirectory.set(directory, project)
      }

      if (!prepared.has(project)) {
        project.refresh(snapshot)
        prepared.add(project)
      }

      const types = project

      return {
        revision: types.revision,
        import: (specifier) => types.import(fromFile, specifier, snapshot),
        library: types.library(snapshot),
      }
    }
  }

  import(fromFile: string, specifier: string): ImportResult {
    return this.request()(fromFile).import(specifier)
  }

  private loadTypeScript(): typeof TS | null {
    if (this.ts === undefined) {
      try {
        this.ts = createRequire(import.meta.url)('typescript') as typeof TS
      } catch {
        this.ts = null
      }
    }

    return this.ts
  }
}

const shared = new DeclarationImporter()

export function declarationRequest(watch?: WatchInputs): DeclarationRequest {
  return shared.request(watch)
}
