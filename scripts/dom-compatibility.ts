import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { compile } from '../src/index.ts'
import { parse } from '../src/compiler/parser/parser.ts'
import { inlineExampleUi } from '../site/src/example-ui.ts'
import { markupOf } from '../site/src/server-programs.ts'

// Compare the same examples as tests/output.test.ts, with @dom added to every DOM component.
// Leave @html-tag first and keep the existing source and its comments intact.
export function domExamples() {
  const ui = readFileSync('packages/rook-ui/loading-dots.rk', 'utf8')

  return ['site/examples', 'examples'].flatMap((folder) =>
    readdirSync(folder).flatMap((file) => {
      if (!file.endsWith('.rk')) return []

      const filename = resolve(folder, file)
      const original = inlineExampleUi(readFileSync(filename, 'utf8'), ui)

      if (markupOf(original) !== true) return []

      const { program } = parse(original)
      const components = program.body.filter((node) => node.kind === 'ComponentDeclaration')

      if (
        !components.length ||
        components.some((node) =>
          node.decorators.some((use) => ['scene', 'pixijs', 'dom'].includes(use.name.name)),
        )
      )
        return []

      let decorated = original

      for (const component of components.reverse()) {
        const after = component.decorators.at(-1)?.end ?? component.htmlTag?.end
        const position = after === undefined ? component.start : original.indexOf('comp ', after)

        decorated = decorated.slice(0, position) + '@dom\n' + decorated.slice(position)
      }

      return [{ filename, original, decorated: 'import { dom } from "rook-dom"\n' + decorated }]
    }),
  )
}

export function compareDom() {
  const examples = domExamples()
  const totals = { original: 0, decorated: 0 }
  let bytes = 0
  const differences: string[] = []

  for (const example of examples) {
    const run = (key: 'original' | 'decorated') => {
      const start = performance.now()
      const result = compile(example[key], { filename: example.filename, markup: true })

      totals[key] += performance.now() - start
      if (result.diagnostics.length)
        throw new Error(example.filename + ': ' + result.diagnostics[0]!.message)

      return result.code
    }
    const original = run('original')
    const decorated = run('decorated')

    bytes += Buffer.byteLength(original)
    if (original !== decorated) differences.push(example.filename)
  }

  return { examples: examples.length, bytes, differences, milliseconds: totals }
}

if (import.meta.main) {
  const result = compareDom()

  console.log(result)
  if (result.differences.length) process.exitCode = 1
}
