import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import { markupProject } from './project.ts'

const cli = new URL('../src/cli.ts', import.meta.url).pathname

function rook(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
}

function node(cwd: string, file: string) {
  return spawnSync(process.execPath, [file], { cwd, encoding: 'utf8' })
}

/** A temporary project: `files` maps relative paths to contents. */
function project(files: Record<string, string>): string {
  const dir = markupProject('rook-cli-')

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }

  return dir
}

const geom = `export interface Point {
    x, y number
}

export func dist(p Point) number {
    return Math.sqrt(p.x ** 2 + p.y ** 2)
}
`

const main = (path: string) => `import { Point, dist } from "${path}"

const p Point = { x: 3, y: 4 }
console.log(dist(p))
`

describe('rook run', () => {
  it('resolves directory imports and re-exports in run and build', { timeout: 15_000 }, () => {
    const dir = project({
      'src/main.rk': main('/lib'),
      'lib/index.rk': 'export { Point, dist } from "./math"',
      'lib/math/index.rk': geom,
    })

    expect(rook(dir, 'run', 'src/main.rk').stdout).toBe('5\n')
    expect(rook(dir, 'build', 'src/main.rk', '--out-dir', 'build').status).toBe(0)
    expect(readFileSync(join(dir, 'build/src/main.js'), 'utf8')).toContain('"../lib/index.js"')
    expect(readFileSync(join(dir, 'build/lib/index.d.ts'), 'utf8')).toContain('"./math/index.js"')
    expect(node(dir, 'build/src/main.js').stdout).toBe('5\n')
  })

  it('runs a program that imports another .rk module', () => {
    const dir = project({ 'geom.rk': geom, 'main.rk': main('./geom.rk') })
    const result = rook(dir, 'run', 'main.rk')

    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('5\n')
  })

  it('reports compile errors and exits with code 1', () => {
    const dir = project({ 'bad.rk': 'let = 1\n' })
    const result = rook(dir, 'run', 'bad.rk')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('bad.rk:1:5: error: expected variable name, found "="')
  })
})

describe('rook build', () => {
  it('writes .js files next to the sources, with the modules they import', () => {
    const dir = project({ 'lib/geom.rk': geom, 'main.rk': main('./lib/geom.rk') })
    const result = rook(dir, 'build', 'main.rk')

    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(
      'main.rk → main.js + .d.ts + .js.map\nlib/geom.rk → lib/geom.js + .d.ts + .js.map\n',
    )
    expect(readFileSync(join(dir, 'main.js'), 'utf8')).toContain(
      'import { dist } from "./lib/geom.js";',
    )
    expect(node(dir, 'main.js').stdout).toBe('5\n')
    expect(readFileSync(join(dir, 'lib/geom.d.ts'), 'utf8')).toBe(`export interface Point {
    x: number;
    y: number;
}
export declare function dist(p: Point): number;
`)
  })

  it('writes and links a stylesheet when requested', () => {
    const dir = project({
      'main.rk':
        'comp Card() { style { p { color: red } }\n return <p /> }\ndocument.body.append(<Card />)',
    })
    const result = rook(dir, 'build', '--css', 'main.rk')

    expect(result.status).toBe(0)
    expect(readFileSync(join(dir, 'main.css'), 'utf8')).toMatch(/p\.rook-card-\w+ \{/)

    const js = readFileSync(join(dir, 'main.js'), 'utf8')

    expect(js).toContain('$$styleLink(new URL("./main.css", import.meta.url));')
    expect(js).not.toContain('color: red')
  })

  it('explains non-inlined components without writing explanations into stdout', () => {
    const dir = project({
      'main.rk': 'export comp Card() { return <p /> }\nconst card = <Card />',
    })
    const result = rook(dir, 'build', '--stdout', '--explain', 'main.rk')

    expect(result.status).toBe(0)
    expect(result.stderr).toContain(
      'main.rk:2:14: <Card> uses a function: the component is exported',
    )
    expect(result.stdout).toContain('const [$$card')
    expect(result.stdout).not.toContain('uses a function')
  })

  it('writes no .d.ts without type checking', () => {
    const dir = project({ 'geom.rk': geom })
    const result = rook(dir, 'build', 'geom.rk', '--no-check')

    expect(result.stdout).toBe('geom.rk → geom.js + .js.map\n')
    expect(existsSync(join(dir, 'geom.d.ts'))).toBe(false)
  })

  it('writes to --out-dir, keeping the folder structure', () => {
    const dir = project({ 'src/lib/geom.rk': geom, 'src/main.rk': main('./lib/geom.rk') })

    rook(dir, 'build', 'src/main.rk', '--out-dir', 'build')
    expect(existsSync(join(dir, 'build/main.js'))).toBe(true)
    expect(existsSync(join(dir, 'build/lib/geom.js'))).toBe(true)
    expect(existsSync(join(dir, 'build/lib/geom.d.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/main.js'))).toBe(false)
    expect(existsSync(join(dir, 'src/lib/geom.d.ts'))).toBe(false)
    expect(node(dir, 'build/main.js').stdout).toBe('5\n')
  })

  it('builds every .rk file in a directory, except node_modules', () => {
    const dir = project({
      'src/a.rk': 'console.log("a")\n',
      'src/nested/b.rk': 'console.log("b")\n',
      'src/node_modules/c.rk': 'console.log("c")\n',
    })

    rook(dir, 'build', 'src', '--out-dir', 'out')
    expect(existsSync(join(dir, 'out/a.js'))).toBe(true)
    expect(existsSync(join(dir, 'out/nested/b.js'))).toBe(true)
    expect(existsSync(join(dir, 'out/node_modules/c.js'))).toBe(false)
  })

  it('writes nothing when a module has errors', () => {
    const dir = project({
      'geom.rk': 'export func dist(p any) number {\n    return "x"\n}\n',
      'main.rk': 'import { dist } from "./geom.rk"\nconsole.log(dist(1))\n',
    })
    const result = rook(dir, 'build', 'main.rk')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('geom.rk:2:12: error: cannot use string as number')
    expect(existsSync(join(dir, 'main.js'))).toBe(false)
    expect(existsSync(join(dir, 'geom.js'))).toBe(false)
  })

  it('prints warnings and still writes the files', () => {
    const dir = project({
      'card.rk':
        'comp Card() {\n    style {\n        h1 { margin: 0 }\n    }\n    return <p />\n}\ndocument.body.append(<Card />)\n',
    })
    const result = rook(dir, 'build', 'card.rk')

    expect(result.status).toBe(0)
    expect(result.stderr).toContain(
      'card.rk:3:9: warning: selector "h1" matches no element of Card',
    )
    expect(existsSync(join(dir, 'card.js'))).toBe(true)
  })

  it('prints the JS of one file with --stdout', () => {
    const dir = project({ 'hello.rk': 'console.log("hi")\n' })
    const result = rook(dir, 'build', 'hello.rk', '--stdout')

    expect(result.stdout).toBe('console.log("hi");\n')
    expect(existsSync(join(dir, 'hello.js'))).toBe(false)
  })

  it('uses TypeScript standard library types without a tsconfig', () => {
    const dir = project({
      'valid.rk': 'const result = Math.imul(3, 4)\nconsole.table([result])\n',
      'invalid.rk': 'const result = Math.imul("three", 4)\n',
    })
    const valid = rook(dir, 'build', 'valid.rk', '--stdout')
    const invalid = rook(dir, 'build', 'invalid.rk', '--stdout')

    expect(valid.status).toBe(0)
    expect(valid.stderr).toBe('')
    expect(valid.stdout).toBe('const result = Math.imul(3, 4);\nconsole.table([result]);\n')
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).toContain('cannot use string as number')
  })

  it('rejects files that are not .rk', () => {
    const dir = project({ 'notes.txt': 'hi' })
    const result = rook(dir, 'build', 'notes.txt')

    expect(result.status).toBe(1)
    expect(result.stderr).toBe('rook: not a .rk file: notes.txt\n')
  })
})

describe('rook check', () => {
  it('rejects removed array syntax', () => {
    const dir = project({ 'app.rk': 'let values []number = []' })
    const result = rook(dir, 'check', 'app.rk')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('write array brackets after the element type')
  })

  it('checks a directory and an imported file without adding or overwriting outputs', () => {
    const dir = project({
      'src/main.rk': 'import { work } from "../work.rk"\nconsole.log(await go work())',
      'src/main.js': '// existing output\n',
      'src/node_modules/invalid.rk': 'const value number = "bad"',
      'work.rk': 'export func work() number { return 42 }',
    })
    const before = readdirSync(dir, { recursive: true }).sort()
    const result = rook(dir, 'check', 'src', 'work.rk')

    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
    expect(readdirSync(dir, { recursive: true }).sort()).toEqual(before)
    expect(readFileSync(join(dir, 'src/main.js'), 'utf8')).toBe('// existing output\n')
  })

  it('reports errors and warnings in aliased and re-exported imports once', () => {
    const dir = project({
      'package.json': '{"imports":{"#api.rk":"./lib/api.rk"}}',
      'app.rk': 'import { answer } from "#api.rk"\nconsole.log(answer)',
      'lib/api.rk': 'export { answer } from "./impl.rk"',
      'lib/impl.rk':
        'export const answer = 42\nconst bad string = answer\nfunc makeOne<T any>() T { return make(T) }',
    })
    const result = rook(dir, 'check', 'app.rk', 'app.rk')

    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(
      result.stderr.match(/lib\/impl\.rk:2:20: error: cannot use number as string/g),
    ).toHaveLength(1)
    expect(result.stderr.match(/lib\/impl\.rk:3:\d+: warning:/g)).toHaveLength(1)
  })

  it('succeeds with warnings and rejects --no-check', () => {
    const dir = project({ 'app.rk': 'func makeOne<T any>() T { return make(T) }' })
    const result = rook(dir, 'check', 'app.rk')

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('warning:')
    expect(rook(dir, 'check', '--no-check', 'app.rk')).toMatchObject({
      status: 1,
      stderr: 'rook: --no-check cannot be used with "check"\n',
    })
  })

  it('colors severity and markers when requested and keeps redirected stderr plain by default', () => {
    const dir = project({
      'app.rk': 'const value number = "bad"\nfunc makeOne<T any>() T { return make(T) }',
    })
    const env = { ...process.env, FORCE_COLOR: undefined, NO_COLOR: undefined }
    const check = (forceColor?: string) =>
      spawnSync(process.execPath, [cli, 'check', 'app.rk'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...env, FORCE_COLOR: forceColor },
      })
    const plain = check()
    const colored = check('1')

    expect(plain.status).toBe(1)
    expect(colored.status).toBe(1)
    expect(plain.stderr).toBe(stripVTControlCharacters(plain.stderr))
    expect(stripVTControlCharacters(colored.stderr)).toBe(plain.stderr)
    expect(colored.stderr).toContain('\x1b[36mapp.rk\x1b[39m\x1b[1m:1:22:\x1b[22m')
    expect(colored.stderr).toContain('\x1b[31merror:\x1b[39m')
    expect(colored.stderr).toContain('\x1b[31m^^^^^\x1b[39m')
    expect(colored.stderr).toContain('\x1b[33mwarning:\x1b[39m')
    expect(colored.stderr).toContain('\x1b[33m^^^^^^^\x1b[39m')
    expect(colored.stderr).toContain(
      '\x1b[31mconst\x1b[39m value \x1b[36mnumber\x1b[39m = \x1b[36m"bad"\x1b[39m',
    )
  })

  it('keeps paths cyan with the muted markup palette and highlights multiline tags', () => {
    const dir = project({
      'app.rk': `comp Card(size "sm", count number) { return <div /> }
const first = <Card size="lg" count={Math.abs(2)} /> // inline
const second = <Card
    size="lg"
    count={3}
/>`,
    })
    const result = spawnSync(process.execPath, [cli, 'check', 'app.rk'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FORCE_COLOR: '2', NO_COLOR: undefined },
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('\x1b[36mapp.rk\x1b[39m')
    expect(result.stderr).toContain('\x1b[38;5;71mCard\x1b[39m')
    expect(result.stderr).toContain('\x1b[38;5;74msize\x1b[39m=\x1b[38;5;110m"lg"\x1b[39m')
    expect(result.stderr).toContain(
      '\x1b[38;5;140mabs\x1b[39m\x1b[38;5;67m(\x1b[39m\x1b[38;5;143m2\x1b[39m',
    )
    expect(result.stderr).toContain('\x1b[2m// inline\x1b[22m')
    expect(result.stderr).toContain('\x1b[2m4 |\x1b[22m     \x1b[38;5;74msize\x1b[39m=')
  })

  it('highlights named and generic types by syntax, including imported prop types', () => {
    const dir = project({
      'types.rk': 'export type ButtonSize "sm"\nexport interface Box<T> { value T }',
      'app.rk': `import { ButtonSize, Box } from "./types.rk"
comp Button(size ButtonSize = "md") { return <button /> }
const Size Box<ButtonSize> = { value: "md" }`,
    })
    const result = spawnSync(process.execPath, [cli, 'check', 'app.rk'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FORCE_COLOR: '2', NO_COLOR: undefined },
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('size \x1b[38;5;73mButtonSize\x1b[39m =')
    expect(result.stderr).toContain(
      'Size \x1b[38;5;73mBox\x1b[39m<\x1b[38;5;73mButtonSize\x1b[39m>',
    )
  })

  it('returns diagnostics without code, workers, maps or declarations when emission is disabled', () => {
    const source = 'export func work() number { return 42 }\nconsole.log(await go work())'

    expect(compile(source, { emit: false, declarations: true })).toEqual({
      code: '',
      diagnostics: [],
      warnings: [],
      dependencies: [],
    })
  })
})

describe('project tools', () => {
  it('formats files and checks formatting without overwriting them', () => {
    const dir = project({ 'src/app.rk': 'func main(){\nconsole.log(1+2)\n}' })
    const path = join(dir, 'src/app.rk')
    const before = readFileSync(path, 'utf8')

    expect(rook(dir, 'fmt', '--check', 'src').status).toBe(1)
    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(rook(dir, 'fmt', 'src').status).toBe(0)
    expect(readFileSync(path, 'utf8')).toBe('func main() {\n    console.log(1 + 2)\n}\n')
    expect(rook(dir, 'fmt', '--check', 'src').status).toBe(0)
  })
})
