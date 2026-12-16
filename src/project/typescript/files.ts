import type * as TS from 'typescript'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pathStats, statVersion } from '../file-version.ts'

export interface WatchInputs {
  root: string
  dependencies: Map<string, string | null>
}

/** Memoizes filesystem observations for one synchronous compilation or editor operation. */
export class FileSnapshot {
  private readonly files = new Map<string, { version: string | null; watchable: boolean }>()
  private readonly directories = new Map<string, boolean>()
  private readonly watch: WatchInputs | undefined
  private compilerDirectory: string | undefined

  constructor(watch?: WatchInputs) {
    this.watch = watch
  }

  ignoreCompilerDirectory(directory: string): void {
    this.compilerDirectory = resolve(directory) + sep
  }

  file(path: string, resolving = false): string | null {
    let file = this.files.get(path)

    if (!file) {
      const stats = pathStats(path)
      const isFile = stats?.isFile() ?? false

      file = { version: stats && isFile ? statVersion(stats) : null, watchable: !stats || isFile }
      this.files.set(path, file)
    }

    if (file.watchable) this.record(path, file.version, resolving)

    return file.version
  }

  directory(path: string): boolean {
    const known = this.directories.get(path)

    if (known !== undefined) return known

    const stats = pathStats(path)
    const current = stats?.isDirectory() ?? false

    this.directories.set(path, current)
    if (!stats) this.record(path, null)

    return current
  }

  private record(path: string, version: string | null, resolving = false): void {
    if (!this.watch) return

    const absolute = resolve(path)

    if (this.compilerDirectory && absolute.startsWith(this.compilerDirectory)) return
    if (this.watch.dependencies.has(absolute)) return
    if (version === null && !within(this.watch.root, absolute)) {
      const directory = dirname(absolute)

      // Follow files sought by an import or extends into shared directories, without adding
      // missing ancestor probes that would make Watchpack watch from the filesystem root.
      if (!resolving || directory === dirname(directory) || !this.directory(directory)) return
    }

    this.watch.dependencies.set(absolute, version)
  }
}

function within(root: string, path: string): boolean {
  const location = relative(root, path)

  return location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location)
}

/** Inputs to a TypeScript resolution or program, including lookups that found nothing. */
export class TypeScriptInputs {
  private readonly files = new Map<string, string | null>()
  private readonly directories = new Map<string, boolean>()

  system(ts: typeof TS, snapshot: FileSnapshot) {
    const file = (path: string) => {
      const current = snapshot.file(path, true)

      this.files.set(path, current)

      return current
    }

    return {
      ...ts.sys,
      fileExists: (path) => file(path) !== null,
      readFile: (path, encoding?: string) =>
        file(path) === null ? undefined : ts.sys.readFile(path, encoding),
      directoryExists: (path) => {
        const exists = snapshot.directory(path)

        this.directories.set(path, exists)

        return exists
      },
    } satisfies TS.System
  }

  unchanged(snapshot: FileSnapshot): boolean {
    for (const [path, version] of this.files) {
      if (snapshot.file(path, true) !== version) return false
    }

    for (const [path, exists] of this.directories) {
      if (snapshot.directory(path) !== exists) return false
    }

    return true
  }
}
