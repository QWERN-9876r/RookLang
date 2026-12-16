// Where compiled code imports the runtime from, in a module of its own: the loader of `rook run`
// needs the name in every worker, without the code generator and the text of the runtime.

export const RUNTIME_MODULE = 'rooklang/runtime'
export const FLATBUFFERS_RUNTIME_MODULE = 'rooklang/runtime/flatbuffers'

/** Internal modules resolved by the development servers and development build plugin. */
export const DEVELOPMENT_RUNTIME = 'virtual:rook-runtime-development/'

/** The entry of a server whose markup is HTML (docs/server.md), found the same way. */
export const SERVER_MODULE = 'rooklang/server'

/**
 * Where the worker module of a module is: a `.worker.js` next to its `.js`, or, where `.rk`
 * files are imported as they are (`rook run`), the module itself with `?goroutines`. Vite drops
 * the query of a worker's URL, so its plugin gives another path (vite.ts).
 */
export function workerUrl(file: string, rewriteImports: boolean): string {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.rk$/, '')

  return rewriteImports ? `./${base}.worker.js` : `./${base}.rk?goroutines`
}
