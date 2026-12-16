import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { moduleProject } from './project.ts'
import { monorepoTypeWatchProject, typeWatchProject } from './type-watch-project.ts'

// `rook run --watch`: a change of a file that the program compiled or read stops it and runs it
// again (src/project/execution/run-file.ts); Ctrl+C ends the watching.

const cli = new URL('../src/cli.ts', import.meta.url).pathname
const hasBun = spawnSync('bun', ['--version']).status === 0

/** Runs `rook run --watch main.rk`; `until(text)` waits for the output to contain the text. */
function watch(dir: string, executable = process.execPath) {
  const child = spawn(executable, [cli, 'run', '--watch', 'main.rk'], { cwd: dir })
  let output = ''
  const waiting: [string, number, () => void][] = []
  const update = (data: Buffer) => {
    output += String(data)
    for (const [text, after, done] of waiting.splice(0)) {
      if (output.includes(text, after)) done()
      else waiting.push([text, after, done])
    }
  }

  child.stdout.on('data', update)
  child.stderr.on('data', update)

  return {
    child,
    output: () => output,
    until: (text: string, after = 0) =>
      new Promise<void>((resolve, reject) => {
        if (output.includes(text, after)) {
          resolve()

          return
        }

        const entry: (typeof waiting)[number] = [
          text,
          after,
          () => {
            clearTimeout(timer)
            resolve()
          },
        ]
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(entry), 1)
          reject(new Error(`rook run --watch did not print ${JSON.stringify(text)}\n${output}`))
        }, 10_000)

        waiting.push(entry)
      }),
    closed: new Promise<number | null>((resolve) => child.on('close', resolve)),
  }
}

describe('rook run --watch', () => {
  it('runs again when the program or a module it imports changes', async () => {
    const dir = moduleProject('rook-watch-')

    writeFileSync(join(dir, 'lib.rk'), 'export const N = 1\n')
    writeFileSync(join(dir, 'main.rk'), 'import { N } from "./lib.rk"\nconsole.log("value", N)\n')

    const run = watch(dir)

    await run.until('value 1\n')
    await run.until('rook: waiting for a change to run again\n')
    writeFileSync(join(dir, 'lib.rk'), 'export const N = 2\n')
    await run.until('value 2\n')
    writeFileSync(
      join(dir, 'main.rk'),
      'import { N } from "./lib.rk"\nconsole.log("value", N * 10)\n',
    )
    await run.until('value 20\n')
    run.child.kill('SIGINT')

    expect(await run.closed).toBe(0)
    expect(run.output()).toContain('rook: lib.rk changed, running again\nvalue 2\n')
  }, 60_000)

  it('stops a program that runs, and waits for a change after a compile error', async () => {
    const dir = moduleProject('rook-watch-')

    writeFileSync(
      join(dir, 'main.rk'),
      'const ticks = tick(50)\nconsole.log("started")\nfor t in ticks {\n}\n',
    )

    const run = watch(dir)

    await run.until('started\n')
    writeFileSync(join(dir, 'main.rk'), 'let = 1\n')
    await run.until('error: expected variable name')
    await run.until('rook: waiting for a change to run again\n')
    writeFileSync(join(dir, 'main.rk'), 'console.log("fixed")\n')
    await run.until('fixed\n')
    run.child.kill('SIGINT')

    expect(await run.closed).toBe(0)
  }, 30_000)

  it.each(hasBun ? [process.execPath, 'bun'] : [process.execPath])(
    'reacts to declaration and tsconfig changes under %s',
    { timeout: 30_000 },
    async (executable) => {
      const dir = moduleProject('rook-watch-types-')
      const edit = typeWatchProject(dir)
      const run = watch(dir, executable)

      try {
        await run.until('value 7\n')
        await run.until('rook: waiting for a change to run again\n')

        const beforeEdit = run.output().length

        edit.declaration('string')
        await run.until('rook: value.d.ts changed, running again', beforeEdit)
        await run.until('cannot use string as number', beforeEdit)
        await run.until('rook: waiting for a change to run again\n', beforeEdit)

        const beforeConfig = run.output().length

        edit.config('string')
        await run.until('rook: tsconfig.json changed, running again', beforeConfig)
        await run.until('value 7\n', beforeConfig)
        await run.until('rook: waiting for a change to run again\n', beforeConfig)

        const beforeExtends = run.output().length

        edit.inheritConfig()
        await run.until('cannot use string as number', beforeExtends)
        await run.until('rook: waiting for a change to run again\n', beforeExtends)

        const beforeInherited = run.output().length

        edit.inherited('string')
        await run.until('rook: contracts.json changed, running again', beforeInherited)
        await run.until('value 7\n', beforeInherited)
        await run.until('rook: waiting for a change to run again\n', beforeInherited)

        const beforeRemoval = run.output().length

        edit.removeDeclaration()
        await run.until('rook: value.d.ts changed, running again', beforeRemoval)
        await run.until('value 7\n', beforeRemoval)
        await run.until('rook: waiting for a change to run again\n', beforeRemoval)

        const beforeAdd = run.output().length

        edit.declaration('number')
        await run.until('rook: value.d.ts changed, running again', beforeAdd)
        await run.until('cannot use number as string', beforeAdd)
        await run.until('rook: waiting for a change to run again\n', beforeAdd)
        run.child.kill('SIGINT')
        expect(await run.closed).toBe(0)
      } finally {
        run.child.kill('SIGTERM')
        await run.closed
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  it.each(hasBun ? [process.execPath, 'bun'] : [process.execPath])(
    'watches shared monorepo declarations and inherited configs under %s',
    { timeout: 45_000 },
    async (executable) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-watch-monorepo-')))
      const { app, config, declaration, writeConfig, writeDeclaration } =
        monorepoTypeWatchProject(root)
      const run = watch(app, executable)
      const ready = 'rook: waiting for a change to run again\n'
      const rerun = async (path: string, change: () => void, expected = 'value 7\n') => {
        const before = run.output().length

        change()
        await run.until(`rook: ${path} changed, running again`, before)
        await run.until(expected, before)
        await run.until(ready, before)
      }

      try {
        await run.until('value 7\n')
        await run.until(ready)
        await rerun(config, () => writeConfig('number'))
        await rerun(declaration, () => writeDeclaration('string'), 'cannot use string as number')
        await rerun(config, () => rmSync(config))
        await rerun(config, () => writeConfig('string'))
        await rerun(declaration, () => rmSync(declaration))
        await rerun(declaration, () => writeDeclaration('number'), 'cannot use number as string')
        run.child.kill('SIGINT')
        expect(await run.closed).toBe(0)
      } finally {
        run.child.kill('SIGTERM')
        await run.closed
        rmSync(root, { recursive: true, force: true })
      }
    },
  )
})
