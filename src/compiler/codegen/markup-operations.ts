import type * as ast from '../ast.ts'
import { widenLiterals } from '../checker/types.ts'
import type { Live, Source } from './reactive.ts'
import type { MarkupSchema, Operation } from '../markup/schema.ts'
import { UpdateEmitter } from './updates.ts'
import { ARROW } from './syntax.ts'

// Operations are expanded by the compiler. Only their operands depend on this particular use.
export abstract class MarkupOperationsEmitter extends UpdateEmitter {
  protected abstract nextId(): number
  protected schema: MarkupSchema | undefined
  private operands: string[] = []

  protected override name(name: string): string {
    if (name === 'document' && this.operands.length && this.lookup(name))
      return 'globalThis.document'
    if (name.startsWith('$$operand')) return this.operands[Number(name.slice(9))]!

    return super.name(name)
  }

  protected operation(code: Operation, ...operands: string[]): string {
    const saved = this.operands

    this.operands = operands
    try {
      if (code.kind !== 'BlockStatement') {
        const text = this.expression(code, ARROW)

        return code === this.schema?.create || code === this.schema?.text ? text : text + ';'
      }

      return this.capture(() => {
        for (const statement of code.body) this.writeStatement(statement)
      })
        .map((line) => line.slice(2))
        .join('\n')
        .trim()
    } finally {
      this.operands = saved
    }
  }

  protected get domOperations(): MarkupSchema | undefined {
    return this.schema?.elements.size === 0 ? this.schema : undefined
  }

  protected appendMarkup(parent: string, children: string[]): string {
    const append = this.domOperations?.append

    if (!append) return `${parent}.append(${children.join(', ')});`
    // A single insertion call can take a batch of children without allocating a temporary array.
    if (
      append.kind === 'CallExpression' &&
      append.callee.kind === 'MemberExpression' &&
      append.callee.property.name === 'append' &&
      append.callee.object.kind === 'Identifier' &&
      append.callee.object.name === '$$operand0' &&
      append.arguments.length === 1 &&
      append.arguments[0]?.kind === 'Identifier' &&
      append.arguments[0].name === '$$operand1'
    )
      return this.operation(append, parent, children.join(', '))

    return children
      .map((child) => {
        if (!child.startsWith('...')) return this.operation(append, parent, child)

        const name = '$$child' + this.nextId()

        return `for (const ${name} of ${child.slice(3)}) { ${this.operation(append, parent, name)} }`
      })
      .join(' ')
  }

  protected listen(element: string, event: string, handler: string): string {
    const operation = this.domOperations?.event
    const name = JSON.stringify(event)

    return operation
      ? this.operation(operation, element, name, handler)
      : `${element}.addEventListener(${name}, ${handler});`
  }

  protected removalArgument(listWithoutKey = false): string {
    const remove = this.domOperations?.remove

    if (!remove) return ''
    // The built-in block helpers already remove a child directly.
    if (
      remove.kind === 'CallExpression' &&
      !remove.arguments.length &&
      !remove.optional &&
      remove.callee.kind === 'MemberExpression' &&
      !remove.callee.optional &&
      remove.callee.property.name === 'remove' &&
      remove.callee.object.kind === 'Identifier' &&
      remove.callee.object.name === '$$operand1'
    )
      return ''

    const body = this.operation(remove, '$$node.parentNode', '$$node')

    return `${listWithoutKey ? ', undefined' : ''}, ($$node) => { ${body} }`
  }
  /**
   * `{value}` that depends on state. Text becomes a text node whose data is replaced; other
   * content is kept by the $$content helper, which replaces its nodes. Returns what to append.
   */
  protected liveChild(
    expression: ast.Expression,
    live: Live,
    sources: ReadonlySet<Source>,
  ): string {
    const type = this.typeOf(expression)
    const kind = type && widenLiterals(type).kind
    const id = this.nextId()

    if (kind === 'string' || kind === 'number') {
      const text = this.liveExpression(expression)
      const node = `$$text${id}`

      const operations = this.domOperations
      const create = operations?.text
        ? this.operation(operations.text, text)
        : `document.createTextNode(${text})`

      this.line(`const ${node} = ${create};`)
      live.depend(
        sources,
        operations?.updateText
          ? this.operation(operations.updateText, node, text)
          : `${node}.data = ${text};`,
      )

      return node
    }

    const name = `$$content${id}`
    const update = `$$updateContent${id}`

    this.line(
      `const [${name}, ${update}] = $$content(${this.liveFunction(expression)}${this.removalArgument()});`,
    )
    live.depend(sources, `${update}();`)

    return name
  }
}
