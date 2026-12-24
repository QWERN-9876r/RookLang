import { workerRuntime } from './worker-runtime.ts'
import {
  DEVELOPMENT_RUNTIME,
  FLATBUFFERS_RUNTIME_MODULE,
  RUNTIME_MODULE,
} from '../runtime-module.ts'
import { RUNTIME_FILES } from '../../runtime/sources.ts'

// The runtime of generated code, src/runtime. A module imports the names of it that its code uses
// from "rooklang/runtime"; with `runtime: 'inline'` the files that have them are put into the
// module instead, for code that runs without imports, such as that of the playground. A module
// keeps what is its own: the start of its workers, whose URL a bundler must see in it, the `go`
// that uses it, and the CSS of its components.

/** How a module gets the runtime: by an import, or with the code of the runtime in it. */
export type RuntimeMode = 'import' | 'inline'

/**
 * Predeclared names of goroutines and channels, and what they are in JS: `close(ch)` is
 * `$$channels.close(ch)`, and `Channel` itself is `$$channels`, so that the names of a program stay
 * its own.
 */
export const PREDECLARED: ReadonlyMap<string, string> = new Map([
  ['abortSignal', '$$channels.abortSignal'],
  ['after', '$$channels.after'],
  ['cancel', '$$cancel'],
  ['Channel', '$$channels'],
  ['Struct', '$$struct'],
  ['close', '$$channels.close'],
  ['done', '$$channels.done'],
  ['signal', '$$channels.signal'],
  ['stream', '$$channels.stream'],
  ['tick', '$$channels.tick'],
  ['Topic', '$$topics'],
  ['transfer', '$$transfer'],
])

interface RuntimeFile {
  /** The code without its imports and the `export` of its declarations. */
  code: string
  /** The files whose names it uses. */
  needs: string[]
}

/** A name of generated code, but not a member: `$$chan(...)`, and not `channel.$$chan`. */
const NAME = /(?<![.\w$])\$\$[A-Za-z_][\w$]*/g

const files = new Map<string, RuntimeFile>()
const owners = new Map<string, string>()

for (const [file, source] of Object.entries(RUNTIME_FILES)) {
  const needs = [...source.matchAll(/^import[\s\S]*?from ['"]\.\/([\w-]+\.js)['"][;]?\n+/gm)].map(
    (match) => match[1]!,
  )

  for (const match of source.matchAll(
    /^export (?:async )?(?:function\*?|class|const|let) (\$\$\w+)/gm,
  )) {
    owners.set(match[1]!, file)
  }

  const code = source
    .replace(/^import[\s\S]*?from ['"]\.\/[\w-]+\.js['"][;]?\n+/gm, '')
    .replace(/^export /gm, '')
    .trimEnd()

  files.set(file, { code, needs })
}

/** The names of the runtime that code uses, in order. */
const developmentNames = new Set(['$$inspectArray', '$$inspectArrayTarget', '$$inspectAwait'])

export function runtimeNames(code: string, development = false): string[] {
  return [...new Set(code.match(NAME))]
    .filter((name) => owners.has(name) || (development && developmentNames.has(name)))
    .sort()
}

/** What gives a module these names of the runtime: an import, or the files that have them. */
export function runtimeCode(
  names: readonly string[],
  mode: RuntimeMode,
  development = false,
  worker?: string,
): string[] {
  if (development && mode === 'import') {
    return [
      `import "${DEVELOPMENT_RUNTIME}inspection.js";`,
      ...runtimeImport(
        names.filter((name) => owners.get(name) !== 'flatbuffers.js'),
        DEVELOPMENT_RUNTIME + 'index.js',
      ),
      ...runtimeImport(
        names.filter((name) => owners.get(name) === 'flatbuffers.js'),
        DEVELOPMENT_RUNTIME + 'flatbuffers.js',
      ),
    ]
  }

  if (names.length === 0) return []

  if (mode === 'import') {
    const flatbuffers = names.filter((name) => owners.get(name) === 'flatbuffers.js')
    const core = names.filter((name) => owners.get(name) !== 'flatbuffers.js')

    return [
      ...runtimeImport(core, RUNTIME_MODULE),
      ...runtimeImport(flatbuffers, FLATBUFFERS_RUNTIME_MODULE),
    ]
  }

  const needed = new Set<string>()
  const add = (file: string) => {
    if (needed.has(file)) return
    needed.add(file)
    for (const other of files.get(file)!.needs) add(other)
  }

  for (const name of names) add(owners.get(name)!)

  // The files only declare, but for a few that register what a thread shares, so their order does
  // not matter: the one of RUNTIME_FILES.
  const code =
    worker !== undefined
      ? workerRuntime(needed, names, worker)
      : [...files]
          .filter(([file]) => needed.has(file))
          .flatMap(([, { code }], i) => [...(i > 0 ? [''] : []), ...code.split('\n')])
  const list = names.join(', ')

  // A function of its own keeps the names of the runtime that are not `$$`, such as check() of
  // decode, apart from those of the program, which may declare a check() too: only the names that
  // the code uses come out of it.
  return [`const { ${list} } = (() => {`, ...code, '', `return { ${list} };`, '})();']
}

function runtimeImport(names: readonly string[], module: string): string[] {
  if (names.length === 0) return []

  const line = `import { ${names.join(', ')} } from "${module}";`

  return line.length <= 100
    ? [line]
    : ['import {', ...names.map((name) => `  ${name},`), `} from "${module}";`]
}

/**
 * The `go` of a module: in a module, a call in a worker that starts with its worker module; in the
 * worker module, a call in the same worker, of a function of `$$goroutines`.
 */
export function moduleGo(
  workerUrl: string | null,
  nodeLoader?: string,
  trace = false,
  profile = false,
): string[] {
  // With the option `trace`, a call passes the line of its `go` (trace.ts).
  const line = trace ? ', line' : ''
  const parameters = line + (profile ? ', profile' : '')
  const args = profile ? line || ', undefined' : line

  if (workerUrl === null) {
    return [
      `const $$go = (fn, args${parameters}) => $$goHere($$goroutines, fn, args${args}${profile ? ', undefined, profile' : ''});`,
    ]
  }

  return [
    ...startWorker(workerUrl, nodeLoader),
    '',
    `const $$go = (name, args${parameters}) => $$goWorker($$startWorker, name, args${args}${profile ? ', profile' : ''});`,
  ]
}

/**
 * The start of a worker of a module: a Web Worker, or a worker thread of Node. Node takes only the
 * path of a `file:` URL, without the query of `app.rk?goroutines`, so its worker starts with a
 * module that imports the whole URL. An absolute URL, such as the Blob of the playground, is used
 * as it is. With `nodeLoader`, as under Vitest or the plugin of Bun, the worker imports the loader
 * of `.rk` files first, since its thread has neither Vite nor the hooks of the main thread: so does
 * the Web Worker of Bun, which also loads its module without the plugins and the query.
 */
function startWorker(url: string, nodeLoader?: string): string[] {
  if (url === 'import.meta.url') {
    return [
      'async function $$startWorker(name) {',
      '  if (typeof Worker === "function") return new Worker(import.meta.url, { type: "module", name });',
      '  const threads = "node:worker_threads";',
      '  const { Worker: NodeWorker } = await import(/* webpackIgnore: true */ /* @vite-ignore */ threads);',
      '  const code = `import ${JSON.stringify(import.meta.url)};`;',
      '  return new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { name });',
      '}',
    ]
  }

  const base = /^[a-z][a-z\d+.-]*:/i.test(url) ? '' : ', import.meta.url'
  const workerUrl = `new URL(${JSON.stringify(url)}${base})`

  if (nodeLoader !== undefined) {
    // The loader registers its hooks when it runs, so the module comes after it, by a dynamic import.
    const code = `\`import ${JSON.stringify(nodeLoader)}; await import(\${JSON.stringify(url.href)});\``

    return [
      'async function $$startWorker(name) {',
      `  const url = new URL(/* @vite-ignore */ ${JSON.stringify(url)}${base});`,
      `  const start = new URL(\`data:text/javascript,\${encodeURIComponent(${code})}\`);`,
      '  if (typeof Worker === "function") return new Worker(start, { type: "module", name });',
      '  const threads = "node:worker_threads";',
      '  const { Worker: NodeWorker } = await import(/* webpackIgnore: true */ /* @vite-ignore */ threads);',
      '  return new NodeWorker(start, { name });',
      '}',
    ]
  }

  const code = '`import ${JSON.stringify(url.href)};`'

  return [
    'async function $$startWorker(name) {',
    '  if (typeof Worker === "function") {',
    `    return new Worker(${workerUrl}, { type: "module", name });`,
    '  }',
    '  const threads = "node:worker_threads";',
    '  const { Worker: NodeWorker } = await import(/* webpackIgnore: true */ /* @vite-ignore */ threads);',
    // Vite bundles the Web Worker; this URL is only for Node.
    `  const url = new URL(/* @vite-ignore */ ${JSON.stringify(url)}${base});`,
    `  const code = ${code};`,
    '  return new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { name });',
    '}',
  ]
}
