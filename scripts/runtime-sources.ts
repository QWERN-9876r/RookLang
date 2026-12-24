import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import ts from 'typescript'
import * as prettier from 'prettier'

// Writes src/runtime/sources.ts: the code of the files of src/runtime as text, which the compiler
// puts into a module with `runtime: 'inline'` (src/compiler/codegen/runtime.ts). The browser compiler cannot
// read files, so the text is a module of its own. `npm run format` runs this after formatting the
// files, and tests/runtime.test.ts checks that the text is that of the files.

const dir = new URL('../src/runtime/', import.meta.url)
const target = new URL('sources.ts', dir)

/**
 * The text of each file but index.js, which only exports the others, and server.js, which is
 * "rooklang/server": a module imports it, the runtime does not put it in.
 */
export function runtimeFiles(): Record<string, string> {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith('.js') && name !== 'index.js' && name !== 'server.js')
    .sort()

  return Object.fromEntries(names.map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]))
}

// Parse the maintained JS at build time. The browser compiler only needs
// offsets into the existing strings, never a second copy or a JS parser.
export function workerSpans(files: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(files).map(([name, source]) => {
      const file = ts.createSourceFile(
        name,
        source,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.JS,
      )
      const spans = file.statements.flatMap((node) =>
        ts.isImportDeclaration(node) ? [] : [node.getStart(file), node.end],
      )

      return [name, spans] as const
    }),
  )
}

if (import.meta.main) {
  const files = runtimeFiles()
  const entries = Object.entries(files).map(
    ([name, code]) => `  ${JSON.stringify(name)}: ${JSON.stringify(code)},`,
  )
  const text = [
    '// Written by scripts/runtime-sources.ts from the files of src/runtime: change them, not this,',
    '// and `npm run format` writes it again.',
    '',
    '/** The code of the runtime by file, for modules that have it in them (codegen/runtime.ts). */',
    'export const RUNTIME_FILES: Readonly<Record<string, string>> = {',
    ...entries,
    '};',
    '',
    '/** Top-level statement offsets, excluding imports and leading comments. */',
    'export const WORKER_SPANS: Readonly<Record<string, readonly number[]>> = {',
    ...Object.entries(workerSpans(files)).map(
      ([name, spans]) => `  ${JSON.stringify(name)}: ${JSON.stringify(spans)},`,
    ),
    '};',
    '',
  ].join('\n')
  const options = await prettier.resolveConfig(target.pathname)

  writeFileSync(target, await prettier.format(text, { ...options, filepath: target.pathname }))
}
