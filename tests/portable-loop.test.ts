import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { moduleProject } from './project.ts'

const program = `
async func sample(n number, width number) number {
  <-after(1)
  const cells = make(float32[], width)
  let a = 1
  let b = 3
  let c = 7
  for i in 0..n {
    if i % 2 == 0 && i % 7 != 1 {
      cells[i % width] += i / 3
      a += cells[i % width]
    } else if i % 5 < 2 {
      b += a % 17
    } else {
      c -= b % 23
    }
  }
  return a + b - c
}

export async func run(n number, width number) number {
  return await(go sample(n,width))
}
`

function compile(source: string, runtime: 'import' | 'inline' = 'import') {
  const result = compileModule(source, { runtime, workerUrl: './main.worker.js' })

  expect(result.diagnostics).toEqual([])

  return result
}

it('proves both branches and bounds before moving any accumulator', () => {
  const { worker } = compile(program)

  expect(worker).toContain('new Float32Array($$a[1])')
  expect(worker).toContain('let $$sum2')
  expect(worker).toContain('$$resumeWork($$goroutines')

  const direct = compile(
    program.replace('float32[], width', 'float64[], n').replaceAll('i % width', 'i'),
  )

  expect(direct.worker).toContain('new Float64Array($$a[0])')
  for (const unsafe of [
    program.replace('float32[], width', 'float32[], width, shared'),
    program.replaceAll('i % width', 'i'),
    program.replace('c -= b % 23', 'console.log(c)'),
    program.replace('c -= b % 23', 'cells[width] = c'),
  ]) {
    expect(compile(unsafe).worker).not.toContain('$$resumeWork')
  }
})

it.each(['inline', 'import'] as const)(
  'preserves branch order, float rounding and private state (%s)',
  (runtime) => {
    const dir = moduleProject('rook-branches-')
    const { code, worker } = compile(program, runtime)

    writeFileSync(join(dir, 'main.js'), code)
    writeFileSync(join(dir, 'main.worker.js'), worker!)
    writeFileSync(
      join(dir, 'test.js'),
      `
    import assert from 'node:assert/strict'
    import {run} from './main.js'
    function reference(n,width){
      const cells=new Float32Array(width)
      let a=1,b=3,c=7
      for(let i=0;i<n;i++){
        if(i%2===0 && i%7!==1){
          cells[i%width]+=i/3
          a+=cells[i%width]
        } else if(i%5<2) b+=a%17
        else c-=b%23
      }
      return a+b-c
    }
    for(const [n,width] of [[5,3],[65536,1],[800001,257],[70000,0],[70000,3.5]]){
      const expected=reference(n,width)
      assert.deepEqual(await Promise.all([run(n,width),run(n,width)]),[expected,expected])
    }
    await assert.rejects(run(70000,-1),RangeError)
  `,
    )

    const child = spawnSync(process.execPath, ['test.js'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 12000,
    })

    expect(child.stderr).toBe('')
    expect(child.status).toBe(0)
  },
  15000,
)

afterEach(() => vi.unstubAllGlobals())

it.each([false, true])(
  'posts a solitary browser computation once before hello, failure=%s',
  async (fails) => {
    const specifier = 'rooklang/runtime'
    const { $$pool } = (await import(specifier)) as {
      $$pool: () => {
        compute: (
          start: unknown,
          slot: number,
          name: string,
          args: number[],
          kind: string,
          plain: boolean,
          wait: boolean,
        ) => Promise<number>
      }
    }

    vi.stubGlobal(Symbol.for('rook.threads'), undefined)

    const thread = {
      postMessage: vi.fn(),
      onmessage: vi.fn<(event: { data: unknown }) => void>(),
      onerror: vi.fn<(event: { error: Error }) => void>(),
    }
    const task = $$pool().compute(
      () => Promise.resolve(thread),
      0,
      'identity',
      [17],
      'batch',
      true,
      true,
    )

    await Promise.resolve()
    expect(thread.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ slot: 0, args: [17], main: expect.anything() as unknown }),
    )
    if (fails) {
      thread.onerror({ error: Error('startup failed') })
      await expect(task).rejects.toThrow('startup failed')
    } else {
      thread.onmessage({ data: { hello: 'peer' } })
      expect(thread.postMessage).toHaveBeenCalledTimes(1)
      thread.onmessage({ data: { returned: 0, value: 17 } })
      expect(await task).toBe(17)
    }
  },
)
