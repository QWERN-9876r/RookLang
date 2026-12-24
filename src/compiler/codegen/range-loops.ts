import type * as ast from '../ast.ts'
import type { RingPlan } from '../analysis/channel-rings.ts'
import { ControlStatementEmitter } from './control-statements.ts'
import { ARROW } from './syntax.ts'

// Numeric ranges evaluate the end once. Private ring loops also select
// the transport and capacity before the first iteration.
export abstract class RangeLoopEmitter extends ControlStatementEmitter {
  protected override forInStatement(node: ast.ForInStatement): void {
    const rings = this.inWorker ? this.options.rings : undefined
    const read = rings?.get(node)

    if (read) {
      const pipe = this.expression(node.iterable, ARROW)

      this.ringVariants(
        pipe,
        read,
        (size) => {
          this.withScope([[node.value.name, 'loop']], () => {
            const value = this.name(node.value.name)
            const body = this.block(() => {
              this.ringReady(pipe, size, true)
              if (size === 1) {
                this.line('const $$item = $$singleTake($$state, $$buffer);')
                this.line('if ($$item === void 0) break;')
              } else {
                this.line('const $$item = $$buffer[$$cursor];')
                this.line(`$$ready = $$ringRelease($$state, ${size});`)
                this.advanceRing(size)
              }

              this.line(`const ${value} = ${read.boolean ? '!!' : ''}$$item;`)
              this.line(this.loopBody(node.body))
            })

            this.line(this.labeled(node, `for (;;) ${body}`))
          })
        },
        () => super.forInStatement(node),
      )

      return
    }

    if (node.iterable.kind !== 'RangeExpression' || node.go) {
      super.forInStatement(node)

      return
    }

    const { from, to } = node.iterable

    this.withScope([[node.value.name, 'loop']], () => {
      const value = this.name(node.value.name)
      const start = `let ${value} = ${this.expression(from, ARROW)}`
      const literal = to.kind === 'NumberLiteral'
      const end = literal ? to.raw : '$$end'
      const init = literal ? start : `${start}, $$end = ${this.expression(to, ARROW)}`
      const head = `for (${init}; ${value} < ${end}; ${value}++)`
      const normal = () => this.line(this.labeled(node, `${head} ${this.loopBody(node.body)}`))
      const send = node.body.body[0]
      const plan = send && rings?.get(send)

      if (!plan || node.body.body.length !== 1 || send?.kind !== 'SendStatement') {
        normal()

        return
      }

      const pipe = this.expression(send.channel, ARROW)

      this.ringVariants(
        pipe,
        plan,
        (size) => {
          const body = this.block(() => {
            this.ringReady(pipe, size, false)

            const payload = this.expression(send.value, ARROW)

            if (size === 1) this.line(`$$singlePut($$state, $$buffer, ${payload});`)
            else {
              this.line(`$$buffer[$$cursor] = ${payload};`)
              this.line(`$$ready = $$ringPublish($$state, ${size});`)
              this.advanceRing(size)
            }
          })

          this.line(this.labeled(node, `${head} ${body}`))
          // A following standalone send or another range resumes here.
          if (size !== 1) this.line(`${pipe}.cursor = $$cursor;`)
        },
        normal,
      )
    })
  }

  // Bound code growth when a worker is shared by many launch sites.
  private ringVariants(
    pipe: string,
    plan: RingPlan,
    emit: (size: number | string) => void,
    fallback: () => void,
  ) {
    const multi = [...plan.sizes].filter((size) => size > 1)
    const variants: (number | string)[] = multi.length > 2 ? ['$$size'] : multi

    if (plan.sizes.has(1)) variants.unshift(1)

    const fast = this.block(() => {
      this.line(`const $$state = ${pipe}.$$ring, $$buffer = ${pipe}.values;`)
      if (variants.includes('$$size')) this.line('const $$size = $$buffer.length;')

      const branch = (size: number | string) => {
        if (size !== 1) this.line(`let $$cursor = ${pipe}.cursor, $$ready = 0;`)
        emit(size)
      }

      if (variants.length === 1) branch(variants[0]!)
      else
        this.line(
          variants
            .map((size, i) => {
              const test = i === variants.length - 1 ? '' : `if ($$buffer.length === ${size}) `

              return test + this.block(() => branch(size))
            })
            .join(' else '),
        )
    })
    const slow = this.block(fallback)

    this.line(`if (${pipe}.$$ring) ${fast} else ${slow}`)
  }

  private ringReady(pipe: string, size: number | string, read: boolean) {
    const wait = () => {
      this.line(`const $$waitSlot = $$ringWait(${pipe}, ${read ? 0 : size});`)
      this.line('if ($$waitSlot) await $$waitSlot;')
      if (read && size !== 1) this.line('if ($$ringDrained($$state)) break;')
    }

    if (size === 1) wait()
    else this.line(`if (!$$ready) ${this.block(wait)}`)
  }

  private advanceRing(size: number | string) {
    if (typeof size === 'number' && (size & (size - 1)) === 0)
      this.line(`$$cursor = ($$cursor + 1) & ${size - 1};`)
    else this.line(`if (++$$cursor === ${size}) $$cursor = 0;`)
  }
}
