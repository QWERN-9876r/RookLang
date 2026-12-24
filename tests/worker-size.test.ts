import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { workerRuntime } from '../src/compiler/codegen/worker-runtime.ts'
import { moduleProject } from './project.ts'

function build(source: string, runtime: 'inline' | 'import' = 'inline') {
  const result = compileModule(source, { runtime, workerUrl: './main.worker.js' })

  expect(result.diagnostics).toEqual([])
  expect(result.worker).toBeDefined()

  return result
}

it('links only reachable inline worker functions and retains channel registration', () => {
  const simple = build('func square(n number) number {return n*n}\nconst p=go square(4)')

  expect(simple.worker).not.toContain('function $$workerBalance')
  expect(simple.worker).not.toContain('function $$traceAwait')

  const timer = build('async func job() number {<-after(1);return 1}\nconst p=go job()')

  expect(timer.worker).toContain('function $$after')
  expect(timer.worker).toContain('function $$message')
  expect(timer.worker).toContain('$$registry().handle ??=')
  expect(timer.worker).not.toContain('function $$fromStream')
  expect(timer.worker).not.toContain('function $$tick(')
})

it('keeps the full Channel object for reflection and indirect access', () => {
  const table = (body: string) =>
    workerRuntime(new Set(['channel.js']), ['$$channels'], body).join('\n')

  expect(table('$$channels.after(2)')).not.toContain('stream: $$stream')
  for (const value of ['log($$channels)', '$$channels[key]', 'const fn=$$channels.after']) {
    expect(table(value)).toContain('stream: $$stream')
  }
})

const source = `
func periodic(n number) number {
  let first = 7
  let second = 11
  for i in 0..n {
    for j in 0..5 {
      if i % 3 == 0 { first += (i * 5 + j) % 11 } else { second -= i % 7 }
    }
  }
  return first * 3 + second
}

async func parent(n number) number { return await(go periodic(n)) }
export async func run(n number) number { return await(go parent(n)) }
`

it.each(['inline', 'import'] as const)(
  'preserves partial periods, checkpoint boundaries and final expressions in %s',
  (runtime) => {
    const { code, worker } = build(source, runtime)

    expect(worker).toContain(', null, 231]')

    const dir = moduleProject('rook-cycle-')

    writeFileSync(join(dir, 'main.js'), code)
    writeFileSync(join(dir, 'main.worker.js'), worker!)
    writeFileSync(
      join(dir, 'test.js'),
      `
 import assert from 'node:assert/strict'
 import {run} from './main.js'
 for(const n of [0,13107,13108,52427,52428,52429,231*310,300007]){
   let a=7,b=11
   for(let i=0;i<n;i++)for(let j=0;j<5;j++){
     if(i%3===0)a+=(i*5+j)%11
     else b-=i%7
   }
   assert.equal(await run(n),a*3+b)
 }
 `,
    )

    const child = spawnSync(process.execPath, ['test.js'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15000,
    })

    expect(child.stderr).toBe('')
    expect(child.status).toBe(0)
  },
  20000,
)

it('skips folding for floating-point updates, unbounded sums and dependencies', () => {
  for (const rhs of ['0.2', 'first % 7', 'i', '1048576', 'i % 0', 'i % 5000']) {
    const { worker } = build(source.replace('i % 7', rhs), 'import')

    expect(worker).toContain('$$from')
    expect(worker).not.toMatch(/, null, \d+\]/)
  }
})
