import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { ScalarStatementEmitter } from './scalar-statements.ts'
import { channelFlow, type PrivateSlot } from './channel-flow.ts'
import { ARROW } from './syntax.ts'

// Only direct references in the declaring function can use its cached state.
// Reject shadowing, captures and uses before initialization conservatively.
function slotUses(list: readonly ast.Statement[]) {
  const slots = new Map<string, PrivateSlot>()

  for (const declaration of list) {
    if (
      declaration.kind !== 'VariableDeclaration' ||
      declaration.keyword !== 'const' ||
      declaration.pattern ||
      declaration.names.length !== 1 ||
      declaration.values.length !== 1
    )
      continue

    const value = declaration.values[0]!
    const name = declaration.names[0]!.name

    if (
      name !== '_' &&
      value.kind === 'ChanExpression' &&
      value.size?.kind === 'NumberLiteral' &&
      value.size.value === 1
    )
      slots.set(name, { declaration, uses: [] })
  }

  // Once a handle is passed to another function, even close(), subsequent
  // operations must account for aliases, waiters and closure. Only a final
  // top-level call is safe: a call inside a loop could precede the next use.
  const escaped = new Set<string>()
  let finalCall: ast.Expression | undefined
  const initialized = new Set<ast.VariableDeclaration>()
  const visit = (node: ast.Node, parent: ast.Node | null, nested: boolean): void => {
    if (!slots.size) return
    if (node.kind === 'Identifier') {
      if (node.name === 'eval') slots.clear()

      const slot = slots.get(node.name)

      if (!slot || slot.declaration.names[0] === node) return
      if (nested || escaped.has(node.name) || !initialized.has(slot.declaration))
        slots.delete(node.name)
      else if (
        (parent?.kind === 'SendStatement' && parent.channel === node) ||
        (parent?.kind === 'UnaryExpression' && parent.operator === '<-')
      )
        slot.uses.push(node)
      else if (parent === finalCall && parent?.kind === 'CallExpression') {
        slot.escape = parent
        escaped.add(node.name)
      } else slots.delete(node.name)

      return
    }

    const blocked =
      nested ||
      node.kind === 'ClassDeclaration' ||
      node.kind === 'ElementExpression' ||
      node.kind === 'EffectStatement' ||
      node.kind === 'MountStatement' ||
      node.kind === 'ComponentDeclaration' ||
      node.kind === 'FuncDeclaration' ||
      node.kind === 'FuncExpression' ||
      node.kind === 'ArrowFunction' ||
      node.kind === 'GoExpression' ||
      (node.kind === 'ForInStatement' && Boolean(node.go))

    forEachChild(node, (child) => visit(child, node, blocked))
  }

  for (const statement of list) {
    finalCall = statement.kind === 'ExpressionStatement' ? statement.expression : undefined
    visit(statement, null, false)
    if (statement.kind === 'VariableDeclaration') initialized.add(statement)
  }

  return slots.values()
}

export abstract class ChannelStatementEmitter extends ScalarStatementEmitter {
  private flow: ReturnType<typeof channelFlow> = null
  private readonly slots = new WeakMap<ast.Node, string>()

  protected override scalarFunctionBody(list: readonly ast.Statement[]): void {
    if (this.options.trace || this.options.profileFile) return super.scalarFunctionBody(list)

    const locals = [...slotUses(list)]
    const outer = this.flow

    this.flow = channelFlow(list, locals, this.lookup('close') === undefined, this.assigned)
    if (this.flow) {
      this.line('const $$traceSlots = !!$$tracer();')
      this.line(this.flow.routes.size ? 'let $$payload, $$route;' : 'let $$payload;')
    }

    for (const { declaration, uses } of locals) {
      if (this.flow?.declarations.has(declaration)) continue
      // Do not skip evaluation of a zero value that calls a constructor.
      if (!uses.length || uses.some((use) => this.receivedZero(use).startsWith('new '))) continue

      const slot = this.temp()

      this.slots.set(declaration, slot)
      for (const use of uses) this.slots.set(use, slot)
    }

    try {
      super.scalarFunctionBody(list)
    } finally {
      this.flow = outer
      for (const { declaration, uses } of locals) {
        this.slots.delete(declaration)
        for (const use of uses) this.slots.delete(use)
      }
    }
  }

  protected override variableDeclaration(node: ast.VariableDeclaration): string {
    if (this.flow?.declarations.has(node)) {
      const name = this.name(node.names[0]!.name)

      return `const ${name} = $$traceSlots ? ${this.expression(node.values[0]!, ARROW)} : null`
    }

    const code = super.variableDeclaration(node)
    const slot = this.slots.get(node)

    return slot ? `${code}, ${slot} = $$slotOf(${this.name(node.names[0]!.name)})` : code
  }

  protected override expressionStatement(node: ast.Expression): string {
    const code = super.expressionStatement(node)

    return this.flow?.closes.has(node) ? `$$traceSlots && ${code}` : code
  }

  // Combine two unconditional sends into a single suspension point. The
  // condition still runs once, before evaluating the chosen operand.
  protected override emitStatement(node: ast.Statement): void {
    const choice = node.kind === 'IfStatement' && this.flow?.choices.get(node)

    if (!choice || node.kind !== 'IfStatement') return super.emitStatement(node)

    const [yes, no] = choice
    const left = this.flow?.routes.get(yes)
    const right = this.flow?.routes.get(no)
    const block = this.block(() => {
      this.line(`const $$side = ${this.expression(node.condition, ARROW)};`)

      const a = this.expression(yes.value, ARROW)
      const b = this.expression(no.value, ARROW)
      const channel = `$$side ? ${this.expression(yes.channel, ARROW)} : ${this.expression(no.channel, ARROW)}`

      this.line(`$$payload = ${a === b ? a : `$$side ? ${a} : ${b}`};`)
      if (left !== undefined && right !== undefined)
        this.line(`$$route = $$side ? ${left} : ${right};`)
      this.line(`if ($$traceSlots) await $$channels.send(${channel}, $$payload);`)
      this.line('else await $$channelTurn();')
    })

    this.line(block)
  }

  protected sharedConsumer(node: ast.SelectStatement): boolean {
    if (!this.flow?.shared.has(node)) return false

    const { names, body } = node.cases[0]!

    this.withScope(
      names.map((name) => [name.name, 'const']),
      () => {
        names.forEach((name, i) => {
          if (name.name !== '_')
            this.line(`const ${this.name(name.name)} = ${i ? 'true' : '$$payload'};`)
        })
        this.statements(body)
      },
    )

    return true
  }

  protected rangeHelper(node: ast.ForInStatement, scalar: boolean) {
    if (!scalar) return '$$channels.range'

    return this.options.rings?.has(node) ? '$$ringRange' : '$$scalarRange'
  }

  protected override chan(node: ast.ChanExpression): string {
    if (!this.inWorker && this.options.rings?.has(node))
      return `$$ringChannel(${this.expression(node.size!, ARROW)}, ${this.zeroValue(node.element)})`

    return super.chan(node)
  }

  protected override call(node: ast.CallExpression): string {
    if (this.inWorker && this.options.rings?.has(node))
      return `$$ringClose(${this.elements(node.arguments)})`

    return super.call(node)
  }

  protected override send(node: ast.SendStatement): string {
    if (this.inWorker && this.options.rings?.has(node))
      return `await $$ringSend(${this.expression(node.channel, ARROW)}, ${this.expression(node.value, ARROW)})`
    if (this.flow?.uses.has(node.channel)) {
      const channel = this.expression(node.channel, ARROW)
      const value = this.expression(node.value, ARROW)
      const index = this.flow.routes.get(node)
      const route = index === undefined ? '' : `$$route = ${index}, `

      return `await ($$traceSlots ? $$channels.send(${channel}, ${value}) : (${route}$$payload = ${value}, $$channelTurn()))`
    }

    const slot = this.slots.get(node.channel)

    if (!slot) return super.send(node)

    return `await $$putSlot(${slot}, ${this.expression(node.channel, ARROW)}, ${this.expression(node.value, ARROW)})`
  }

  protected override receive(node: ast.Expression, withOk: boolean): string {
    if (this.flow?.uses.has(node)) {
      const value = withOk ? '[$$payload, true]' : '$$payload'

      return `($$traceSlots ? ${super.receive(node, withOk)} : $$readyValue(${value}))`
    }

    const slot = this.slots.get(node)

    if (!slot || withOk) return super.receive(node, withOk)

    return `$$takeSlot(${slot}, ${this.expression(node, ARROW)})`
  }

  protected selectResult(
    node: ast.SelectStatement,
    plan: string,
    operations: string[],
    hasDefault: boolean,
    trace: string,
  ): void {
    const args = operations.join(', ')
    const pair = plan === 'rr' && !trace
    const call = pair
      ? `$$selectReceives(${args}, ${hasDefault})`
      : `$$selectPlan("${plan}", [${args}], ${hasDefault}${trace})`
    const slots = pair
      ? node.cases.flatMap(({ operation }) =>
          operation?.kind === 'UnaryExpression' ? [this.slots.get(operation.argument)] : [],
        )
      : []
    const names = '$$case, $$received, $$ok'

    if (this.flow?.selections.has(node)) {
      // No other task can see the scalar. Reuse it across the await instead
      // of keeping a second copy of the value and the route in the async frame.
      const shared = this.flow.shared.has(node)
      const target = shared ? '[, $$payload]' : '[$$route, $$payload]'
      const traced = this.block(() => this.line(`${target} = await ${call};`))
      const ready = this.block(() => {
        this.line('await $$channelTurn();')
      })

      this.line(`if ($$traceSlots) ${traced} else ${ready}`)
      if (!shared) this.line('const $$case = $$route, $$received = $$payload, $$ok = true;')

      return
    }

    // Both operands are stable locals. Commit now and yield once, like a ready runtime pair.
    if (slots[0] && slots[1]) {
      this.line(`let $$case = $$pickSlot(${slots[0]}, ${slots[1]}), $$received, $$ok;`)

      const ready = this.block(() => {
        this.line(`$$received = ($$case === 0 ? ${slots[0]} : ${slots[1]}).shift();`)
        this.line('$$ok = true;')
        this.line('await $$channelTurn();')
      })
      const slow = this.block(() => this.line(`[${names}] = await ${call};`))

      this.line(`if ($$case >= 0) ${ready} else ${slow}`)

      return
    }

    this.line(`const [${names}] = await ${call};`)
  }
}
