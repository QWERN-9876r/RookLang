// Compile both versions outside the timer. Use the same inputs and alternate run order.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileModule } from '../src/compiler/compile.ts'

const source = readFileSync(new URL('integers.rk', import.meta.url), 'utf8')
const root = process.env['ROOK_BENCH_ROOT']
const runs = 21
const workloads = [
  ['sum32', 0, 1, 47999055],
  ['rangeCast', 0, 1, 47999055],
  ['sumSafe', 0, 1, 1500000500000],
  ['polynomial', 0, 1, 232999536],
  ['remainder', 37, 1, 151000000],
  ['dynamic', 50000, 20, 1249975000],
  ['guarded', 50000, 20, 1249975000],
  ['descending', 1000000, 1, 500000500000],
  ['dynamicRange', 1000000, 1, 47999055],
  ['branched', 40000, 25, -20000],
  ['piecewise', 37, 1, 666739883],
] as const

function build(compile: typeof compileModule) {
  const result = compile(source, { runtime: 'inline' })

  if (result.diagnostics.length) throw Error(JSON.stringify(result.diagnostics))

  return `data:text/javascript,${encodeURIComponent(result.code)}`
}

const versions = [build(compileModule)]

if (root) {
  const url = pathToFileURL(resolve(root, 'src/compiler/compile.ts'))
  const old = (await import(url.href)) as { compileModule: typeof compileModule }

  versions.unshift(build(old.compileModule))
}

console.log(process.version, runs, 'samples in ms per million iterations')

for (const [name, input, repeats, expected] of workloads) {
  // A fresh module per case keeps V8 feedback for $$checkInteger independent
  // of whether earlier workloads called it with small or large numbers.
  const functions: ((value: number) => number)[] = []

  for (const [i, version] of versions.entries()) {
    const module = (await import(`${version}#${name}-${i}`)) as Record<
      string,
      (value: number) => number
    >

    functions.push(module[name]!)
  }

  const samples = functions.map((): number[] => [])

  for (let round = -5; round < runs; round++) {
    for (let i = 0; i < functions.length; i++) {
      const index = round % 2 ? functions.length - 1 - i : i
      const fn = functions[index]!
      const start = performance.now()
      let sum = 0

      for (let j = 0; j < repeats; j++) sum += fn(input)

      const elapsed = performance.now() - start

      if (sum !== expected * repeats) throw Error(`wrong result for ${name}`)
      if (round >= 0) samples[index]!.push(elapsed)
    }
  }

  const checks = functions.map((fn) => fn.toString().match(/\$\$checkInteger\(/g)?.length ?? 0)
  const medians = samples.map((times) => times.sort((a, b) => a - b)[Math.floor(runs / 2)]!)

  const identical = versions.length > 1 && functions[0]!.toString() === functions[1]!.toString()

  console.log(name, JSON.stringify({ expected, checks, medians, identical }))
}
