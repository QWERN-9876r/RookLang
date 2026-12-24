import { RUNTIME_FILES, WORKER_SPANS } from '../../runtime/sources.ts'

interface Part {
  name?: string
  code: string
}

const cache = new Map<string, Part[]>()

// The index is computed from the JS syntax tree, so nested declarations,
// templates and multiline functions always stay with their enclosing statement.
function parts(file: string) {
  const cached = cache.get(file)

  if (cached) return cached

  const spans = WORKER_SPANS[file]!
  const source = RUNTIME_FILES[file]!
  const result: Part[] = []

  for (let i = 0; i < spans.length; i += 2) {
    const code = source.slice(spans[i], spans[i + 1]).replace(/^export /, '')
    const name = /^(?:async )?function\*? (\$\$\w+)\(/.exec(code)?.[1]

    result.push(name ? { code, name } : { code })
  }

  cache.set(file, result)

  return result
}

// Keep the complete public table when Channel itself escapes. Otherwise
// only direct method calls and the empty channel can be observed.
function channels(code: string, body: string) {
  const used = new Set(['EMPTY'])

  for (const match of body.matchAll(/\$\$channels\b(?:\.(\w+)\()?/g)) {
    if (!match[1]) return code
    used.add(match[1])
  }

  return code
    .split('\n')
    .filter((line) => {
      const field = /^ {2}(\w+): /.exec(line)?.[1]

      return !field || used.has(field)
    })
    .join('\n')
}

export function workerRuntime(files: ReadonlySet<string>, names: readonly string[], body: string) {
  const statements: Part[] = []
  const functions = new Map<string, string>()
  const live = new Set(names)
  const visit = (code: string) => {
    for (const name of code.match(/\$\$\w+/g) ?? []) live.add(name)
  }

  // Retain every initializer, registration, class and unprefixed helper.
  // Only named runtime functions are safe to omit without evaluating JS.
  for (const file of Object.keys(RUNTIME_FILES)) {
    if (!files.has(file)) continue
    for (const part of parts(file)) {
      const code = file === 'channel.js' ? channels(part.code, body) : part.code

      if (part.name) functions.set(part.name, code)
      else visit(code)
      statements.push(code === part.code ? part : { code })
    }
  }

  for (const name of live) {
    const code = functions.get(name)

    if (code) visit(code)
  }

  return statements
    .filter((part) => !part.name || live.has(part.name))
    .flatMap((part) => part.code.split('\n'))
}
