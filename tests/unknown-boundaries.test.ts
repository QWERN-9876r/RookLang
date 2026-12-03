import { describe, expect, it } from 'vitest'
import { compileModule } from '../src/compile.ts'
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
