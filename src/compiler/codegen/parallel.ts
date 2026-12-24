import type * as ast from '../ast.ts'
import { arrayName, arrayUses, partFunction, partOf, writesArray } from '../analysis/go-for.ts'
import { goCaptures } from '../analysis/goroutines.ts'
import { declaredIn } from '../analysis/names.ts'
import { snapshotLayout } from './struct-snapshots.ts'
import type { BindingKind } from './analysis.ts'
import { BalanceEmitter } from './balance.ts'
import { ARROW } from './syntax.ts'
import { profileArgument } from './trace.ts'

// `go for i, v in items { ... }`: `await $$goFor("$$goroutine0", items, ...)` splits the array into
// parts and runs each as a goroutine (src/runtime/parallel.js). In the worker module, the function of a part
// loops over it: `i` is the index in the whole array, from `$$from`, the index of the part's first
// element, and `items[i]` is `items[$$i]`, the index in the part. The part goes back if the body
// writes into it; a typed array is moved back, not copied.

export abstract class ParallelLoopEmitter extends BalanceEmitter {
  protected override forInStatement(node: ast.ForInStatement): void {
    const loop = partOf(node)

    if (loop) {
      this.partLoop(node, loop)

      return
    }

    if (!node.go) {
      super.forInStatement(node)

      return
    }

    const args = [
      JSON.stringify(this.options.goroutineTargets.get(node) ?? null),
      this.expression(node.iterable, ARROW),
      ...goCaptures(this.program, node, this.options.goroutineFacts?.captures).map((name) =>
        this.name(name),
      ),
    ]

    const line = this.traced(node)
    const profile = profileArgument(this.options, node.start)
    const locations = line + profile
    const start = locations
      ? `(name, args) => $$go(name, args${locations})`
      : (this.options.dispatch?.get(node) ?? '$$go')
    const plan = this.options.goroutineFacts?.snapshotLoops.get(node)
    let dispatch = start

    if (plan) {
      const name = (factory: string) => this.name(factory)
      const part = partFunction(
        node,
        '$$localPart',
        goCaptures(this.program, node, this.options.goroutineFacts?.captures),
      )
      const [params, body] = this.func(part.params, part.body)

      const { element, captures } = plan
      const fields = element ? snapshotLayout(element, name) : 'null'
      const factory = element ? name(element.factory) : 'null'
      const captured = captures.some(Boolean)
        ? `, [${captures.map((entry) => (entry ? snapshotLayout(entry, name) : 'null')).join(', ')}]`
        : profile
          ? ', []'
          : ''

      dispatch = `$$sharedParts(${start}, ${fields}, ${factory}, async (${params}) => ${body}${captured}${profile})`
    }

    const run = `$$goFor(${dispatch}, ${args.join(', ')})`

    this.line(`await ${line ? `$$traceAwait(${run}${line})` : run};`)
  }

  /** The loop over a part, in the function of the worker module that runs it. */
  private partLoop(node: ast.ForInStatement, loop: ast.ForInStatement): void {
    const array = this.name(arrayName(loop) ?? '$$items')
    const uses = arrayUses(loop)
    const key = node.key && node.key.name !== '_' ? node.key.name : null
    const value = node.value.name === '_' ? null : node.value.name
    const bindings = [key, value].flatMap((name): [string, BindingKind][] =>
      name === null ? [] : [[name, 'loop']],
    )
    // A declaration of the same name in the body would clash with the loop's in one block.
    const hidden = declaredIn(node.body.body).some((name) => name === key || name === value)

    for (const element of uses.elements) this.partElements.add(element)
    this.withScope(bindings, () => {
      const body = this.withBreakTarget(null, () =>
        this.block(() => {
          if (key !== null) this.line(`const ${this.name(key)} = $$from + $$i;`)
          if (value !== null) this.line(`const ${this.name(value)} = ${array}[$$i];`)
          if (hidden) this.line(this.blockStatement(node.body))
          else this.blockStatements(node.body.body)
        }),
      )

      this.line(`for (let $$i = 0; $$i < ${array}.length; $$i++) ${body}`)
    })
    for (const element of uses.elements) this.partElements.delete(element)

    if (!writesArray(loop, uses)) return

    // The part of a typed array moves back; without types, $$transfer leaves an array as it is.
    const plain = this.options.types?.get(loop.iterable)?.kind === 'array'

    const move = this.options.trace || this.options.profileFile ? '$$transfer' : '$$transferPart'

    this.line(plain ? `return ${array};` : `return ${move}(${array});`)
  }
}
