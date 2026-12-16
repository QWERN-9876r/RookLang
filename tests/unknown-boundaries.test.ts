import { describe, expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { compile as compileInBrowser } from '../src/browser.ts'
import { compile } from '../src/index.ts'

describe('unknown at JS boundaries', () => {
  for (const compiler of [compileModule, compile]) {
    it('checks JSON.parse even when the function is aliased', () => {
      const result = compiler(`
const parse = JSON.parse
const value = parse("1")
const unchecked number = value
`)

      expect(result.diagnostics.map(({ message }) => message)).toEqual([
        'cannot use unknown as number',
      ])
    })
  }

  it('can narrow unknown and pass it to decode', () => {
    const result = compile(
      `
export const value unknown = JSON.parse("1")
if typeof value == "number" {
    const known number = value
}
const decoded, err = decode<number>(value)
`,
      { declarations: true },
    )

    expect(result.diagnostics).toEqual([])
    expect(result.declarations).toContain('value: unknown')
    expect(result.code).toContain('$$decode(value, "number")')
  })

  it('narrows unknown with Array.isArray in both compilers', () => {
    const source = `
func inspect(value unknown) {
    if !Array.isArray(value) {
        return
    }
    for item in value {
        const checked string = item
    }
}
func inspectPath(box { items unknown }) {
    if Array.isArray(box.items) {
        const items unknown[] = box.items
    }
}
func known(value ?(string | number[])) {
    if Array.isArray(value) {
        for item in value { const n number = item }
    } else {
        const text ?string = value
    }
}
`

    for (const result of [compile(source), compileInBrowser(source)]) {
      expect(result.diagnostics.map(({ message }) => message)).toEqual([
        'cannot use unknown as string',
      ])
    }
  })

  it('does not narrow with a shadowing Array value', () => {
    const result = compile(`func inspect(Array { isArray func(unknown) bool }, value unknown) {
    if Array.isArray(value) {
        for item in value { console.log(item) }
    }
}`)

    expect(result.diagnostics.map(({ message }) => message)).toEqual([
      'cannot iterate over unknown',
    ])
  })
})

describe('typed server roots', () => {
  const server = `
import { handler, serve } from "rooklang/server"
comp App(request Request, title string) {
    return <h1>{title}</h1>
}
`

  it('rejects missing properties and wrong values', () => {
    for (const call of ['handler(App)', 'handler(App, { title: 1 })', 'serve(App, { port: 0 })']) {
      expect(compile(server + call, { markup: 'html' }).diagnostics, call).not.toEqual([])
    }
  })

  it('gives callbacks a Request and checks the result against the root', () => {
    expect(
      compile(server + 'handler(App, request => ({ title: request.url }))', { markup: 'html' })
        .diagnostics,
    ).toEqual([])
  })
})
