import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { format, references, rename, signatureHelp } from '../src/index.ts'

describe('editor tools', () => {
  it('renames only the selected binding and preserves shorthand object keys', () => {
    const source = `const count = 0
func inner(count number) { console.log(count) }
const value = { count }`

    expect(rename(source, source.lastIndexOf('count'), 'total')).toMatchObject([
      { start: { line: 1, column: 7 }, newText: 'total' },
      { start: { line: 3, column: 17 }, newText: 'count: total' },
    ])
    expect(() => rename(source, source.indexOf('count'), 'value')).toThrow('already used')
    expect(() => rename(source, source.indexOf('count'), 'return')).toThrow('rook identifier')
  })

  it('renames component tags in opening and closing positions', () => {
    const source = 'comp Old() { return <p /> }\nconst x = <Old></Old>'
    const edits = rename(source, source.lastIndexOf('Old'), 'New', { markup: true })

    expect(edits.map(({ start }) => start)).toEqual([
      { line: 1, column: 6 },
      { line: 2, column: 12 },
      { line: 2, column: 18 },
    ])
  })

  it('follows re-exports and namespace uses without renaming explicit local aliases', () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-refs-'))

    try {
      const origin = join(root, 'numbers.rk')
      const barrel = join(root, 'barrel.rk')
      const app = join(root, 'app.rk')
      const source = 'export const numberValue = 41'
      const use = `import { numberValue as value } from "./barrel.rk"
import * as numbers from "./numbers.rk"
console.log(value, numbers.numberValue)`

      writeFileSync(origin, source)
      writeFileSync(barrel, 'export { numberValue } from "./numbers.rk"')
      writeFileSync(app, use.replace('numbers.numberValue', '42'))

      const documents = new Map([[app, use]])

      expect(
        references(source, source.indexOf('numberValue'), { filename: origin, root, documents }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ filename: origin, declaration: true }),
          expect.objectContaining({ filename: barrel, declaration: false }),
          expect.objectContaining({ filename: app, start: { line: 1, column: 10 } }),
          expect.objectContaining({ filename: app, start: { line: 3, column: 28 } }),
        ]),
      )
      expect(
        rename(use, use.lastIndexOf('value'), 'amount', { filename: app, root, documents }),
      ).toMatchObject([
        { filename: app, start: { line: 1, column: 25 }, newText: 'amount' },
        { filename: app, start: { line: 3, column: 13 }, newText: 'amount' },
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('renames a bound component property through its imports', () => {
    const root = mkdtempSync(join(tmpdir(), 'rook-component-refs-'))

    try {
      const filename = join(root, 'card.rk')
      const app = join(root, 'app.rk')
      const source = 'export comp Card(bind title string) { return <p>{title}</p> }'

      writeFileSync(filename, source)
      writeFileSync(
        app,
        'import { Card } from "./card.rk"\nlet value = "Hi"\nconst card = <Card bind:title={value} />',
      )
      expect(
        rename(source, source.indexOf('title'), 'label', { filename, root, markup: true }),
      ).toMatchObject([
        { filename, newText: 'label' },
        { filename, newText: 'label' },
        { filename: app, start: { line: 3, column: 25 }, newText: 'label' },
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('shows named class and TypeScript parameters', () => {
    const method =
      'class Counter { add(amount number) {} }\nconst counter = new Counter()\ncounter.add('
    const builtin = 'JSON.stringify('

    expect(signatureHelp(method, method.length)?.signatures[0]?.label).toBe(
      'func add(amount number)',
    )
    expect(signatureHelp(builtin, builtin.length)?.signatures[0]?.label).toContain('value any')
  })

  it('shows the innermost call signature and its active argument while typing', () => {
    const source = 'func add(a number, b number) number { return a + b }\nconsole.log(add(1, '
    const help = signatureHelp(source, source.length)

    expect(help?.signatures[0]?.label).toBe('func add(a number, b number) number')
    expect(help?.activeParameter).toBe(1)
    expect(help?.signatures[0]?.parameters[1]?.label).toEqual([19, 27])
  })

  it('formats embedded Rook while preserving text, templates and comments', () => {
    const source =
      'comp App(){\n// keep\nconst value=1+2\nreturn <div   id={value}>Hello {value+1}!</div>\n}'
    const result = format(source, { markup: true })

    expect(result.diagnostics).toEqual([])
    expect(result.code).toContain('    // keep\n    const value = 1 + 2\n')
    expect(result.code).toContain('Hello {value + 1}!')
    expect(format(result.code, { markup: true })).toEqual(result)

    const markup = format('const node=<div>\n<span>Hello</span>\n</div>', { markup: true })

    expect(markup.code).toBe('const node = <div>\n    <span>Hello</span>\n</div>\n')
    expect(format('const message=`keep  spaces ${5}`').code).toContain('`keep  spaces ${5}`')
  })

  it('keeps separation between a keyword and a unary expression or array literal', () => {
    const source = `func allowed(locked bool) bool { return!locked }

func choose(locked bool) number[] {
    if!locked { return[1] }
    return[
        1,
        2,
    ]
}
`
    const result = format(source)

    expect(result).toEqual({
      code: source
        .replace('return!', 'return !')
        .replace('if!', 'if !')
        .replaceAll('return[', 'return ['),
      diagnostics: [],
    })
    expect(format(result.code)).toEqual(result)
  })
})
