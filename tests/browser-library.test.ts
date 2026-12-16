import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { compile as browser, complete } from '../src/browser.ts'
import { DATA } from '../src/browser-library/data.ts'
import { compile as node } from '../src/index.ts'

describe('generated browser library', () => {
  it('types DOM results and validates their members', () => {
    const source = `
const field = document.createElement("input")
const value string = field.value
const handle number = setTimeout(() => field.focus(), 10)
clearTimeout(handle)
document.body.append(field)
`

    expect(browser(source).diagnostics).toEqual([])
    expect(
      browser('const invalid = document.createElement("input").unknownMember').diagnostics[0]
        ?.message,
    ).toBe('HTMLInputElement has no member "unknownMember"')
  })

  it('keeps the types of promises, generics and browser data boundaries', () => {
    const source = `
const names = new Map(["a", "bb"].map(name => [name, name.length]))
const count ?number = names.get("a")
const lengths number[] = await Promise.all([1, Promise.resolve(3)])
const response = await fetch("/")
const data unknown = await response.json()
const decoded, err = decode<string[]>(data)
`

    expect(browser(source).diagnostics).toEqual([])
    expect(
      browser('const values string[] = await (await fetch("/")).json()').diagnostics[0]?.message,
    ).toBe('cannot use unknown as string[]')
    expect(browser('const parsed number = JSON.parse("1")').diagnostics[0]?.message).toBe(
      'cannot use unknown as number',
    )
  })

  it('offers generated members in completion and agrees with Node about shared API errors', () => {
    const source = 'const element = document.body\nelement.ap'
    const diagnostics = (text: string) => node(text).diagnostics.map(({ message }) => message)
    const misuse = 'const numberValue number = new URL("https://example.com").pathname'

    expect(complete(source, source.length).items.map(({ name }) => name)).toContain('append')
    expect(browser(misuse).diagnostics.map(({ message }) => message)).toEqual(diagnostics(misuse))
    expect(browser('process.exit(0)').diagnostics[0]?.message).toBe('unknown has no member "exit"')
  })

  it('keeps the compressed data within the browser library size budget', () => {
    expect(gzipSync(DATA).length).toBeLessThan(125 * 1024)
  })
  it('bundles the browser compiler with the data and without TypeScript', async () => {
    const modules: string[] = []

    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        lib: {
          entry: fileURLToPath(new URL('../src/browser.ts', import.meta.url)),
          formats: ['es'],
        },
        write: false,
      },
      plugins: [
        {
          name: 'inspect-browser-compiler',
          generateBundle(_, bundle) {
            for (const output of Object.values(bundle)) {
              if (output.type === 'chunk') modules.push(...output.moduleIds)
            }
          },
        },
      ],
    })
    expect(modules.some((id) => id.includes('/src/browser-library/data.ts'))).toBe(true)
    expect(
      modules.some(
        (id) => id.includes('/node_modules/typescript/') || id.includes('/src/project/typescript/'),
      ),
    ).toBe(false)
  })
})
