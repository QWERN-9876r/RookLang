import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sourceMapComment, type SourceMap } from '../../compiler/source-map.ts'
import { pathVersion, type WatchDependencies } from '../file-version.ts'

// The directory of a run of a program, ROOK_RUN_CACHE: the compiled code of its modules, which the
// worker threads of `go` take instead of compiling them again, and `files`, the list of the files
// that the run compiled or read, which `rook run --watch` watches (run-file.ts). The loader of
// Node (loader.ts) and the plugin of Bun (bun.ts) keep it; neither loads the compiler for it.

/** The file of the cache for the code of a URL, query included. */
export function cachedFile(cache: string, url: string): string {
  return join(cache, `${createHash('sha1').update(url).digest('hex')}.js`)
}

/** The code with its source map in it. */
export function withMap(code: string, map: SourceMap | undefined): string {
  if (map === undefined || code === '') return code

  const data = Buffer.from(JSON.stringify(map)).toString('base64')

  return `${code}${sourceMapComment(`data:application/json;base64,${data}`)}`
}

/** Adds files that the runtime loaded to the list of the run. */
export function listFiles(cache: string, paths: readonly string[]): void {
  listWatchDependencies(cache, new Map(paths.map((path) => [path, pathVersion(path)])))
}

/** Records the versions seen by compilation, including paths that did not yet exist. */
export function listWatchDependencies(cache: string, dependencies: WatchDependencies): void {
  if (dependencies.size === 0) return

  const lines = [...dependencies].map((entry) => JSON.stringify(entry))

  appendFileSync(join(cache, 'files'), lines.join('\n') + '\n')
}

export function readWatchDependencies(cache: string): WatchDependencies {
  const files = new Map<string, string | null>()
  let contents: string

  try {
    contents = readFileSync(join(cache, 'files'), 'utf8')
  } catch {
    return files
  }

  // The child can still be appending. Only read complete records and retain the first version.
  for (const line of contents.split('\n').slice(0, -1)) {
    const [path, version] = JSON.parse(line) as [string, string | null]

    if (!files.has(path)) files.set(path, version)
  }

  return files
}
