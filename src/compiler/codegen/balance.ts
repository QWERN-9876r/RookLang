import type * as ast from '../ast.ts'
import { RangeLoopEmitter } from './range-loops.ts'

// The original statements remain the fallback for small ranges, JS callers
// with nonnumeric input, and runtimes without a worker coordinator.
export abstract class BalanceEmitter extends RangeLoopEmitter {
  protected override writeStatement(node: ast.Statement): void {
    const tail = this.inWorker && this.options.balance?.tails.get(node)

    if (tail) {
      const args = tail.args.map((name) => this.name(name)).join(', ')

      this.line(
        `const $$resume = $$resumeWork($$goroutines, ${JSON.stringify(tail.name)}, [${args}]);`,
      )
      this.line('if ($$resume) return $$resume;')
    }

    super.writeStatement(node)
  }

  // Only the portable copy has checkpoints. Do not slow down the ordinary
  // synchronous function or change the order of floating-point additions.
  protected portableWorkers(): string {
    const kernels = this.options.balance?.kernels

    if (!kernels?.size) return ''

    const entries = Array.from(kernels, ([name, spec]) => {
      const { bound, fixed, body, initial, result, arrays, weight, dynamic, extra, lengths } = spec

      const cost = dynamic.length ? JSON.stringify([weight, ...dynamic]) : weight
      const storage = [...arrays, ...extra]
      const state = storage.length ? `, ($$a) => [${storage.join(', ')}]` : ''
      const sizes = spec.period
        ? (storage.length ? '' : ', null') + ', null, ' + spec.period
        : lengths.length
          ? ', ' + JSON.stringify(lengths)
          : ''
      const load = extra
        .map((_, i) => `  let $$sum${i + 1} = $$buffers[${arrays.length + i}];\n`)
        .join('')
      const save = extra
        .map((_, i) => `  $$buffers[${arrays.length + i}] = $$sum${i + 1};\n`)
        .join('')
      // Keep private array references in locals across the hot loop.
      const locals = arrays.map((_, i) => `  const $$buf${i} = $$buffers[${i}];\n`).join('')
      const loop = body.replace(/\$\$buffers\[(\d+)\]/g, (_, index: string) => `$$buf${index}`)
      // Widths are positive integers on this path. Reconstruct the cursor
      // from the chunk offset and wrap once per outer iteration.
      const cursors = spec.cursors
        .map((i) => `  const $$size${i} = $$a[${i}];\n  let $$cursor${i} = $$from % $$size${i};\n`)
        .join('')
      const advance = spec.cursors
        .map((i) => ` if (++$$cursor${i} === $$size${i}) $$cursor${i} = 0;`)
        .join('')
      const finish =
        result === '$$sum'
          ? '$$sum'
          : `$$to === ${bound < 0 ? fixed : '$$a[' + bound + ']'} ? ${result} : $$sum`

      return `[${JSON.stringify(name)}]: [${spec.args.length}, ${bound}, ${fixed}, ${initial}, ($$a, $$from, $$to, $$sum${storage.length ? ', $$buffers' : ''}) => {
${locals}${load}${cursors}  for (let $$i = $$from; $$i < $$to; $$i++) { ${loop}${advance} }
${save}  return ${finish};
}, ${cost}${state}${sizes}]`
    })

    return `() => ({ ${entries.join(', ')} })`
  }
}
