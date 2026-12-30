import { proven } from '../checker/integer-ranges.ts'
import type * as ast from '../ast.ts'
import { implicitReceivers } from '../analysis/implicit-receivers.ts'
import { decoratedName } from '../analysis/decorators.ts'
import { isIterator, usesThis } from '../analysis/iterators.ts'
import { containsElement, startsWithObjectLiteral } from './analysis.ts'
import { CommentEmitter } from './comment-emitter.ts'
import { PREDECLARED } from './runtime.ts'
import { ARROW, CONDITIONAL, POSTFIX, PRIMARY } from './syntax.ts'

/** Expressions, with the parentheses that JS operator precedence requires. */
export abstract class ExpressionEmitter extends CommentEmitter {
  protected loopChecks?: ReadonlySet<ast.Expression>

  protected safeInteger(node: ast.Expression): boolean {
    return !!this.loopChecks?.has(node) || proven(this.options.types, node)
  }

  /** Parameters and body of a function; implemented by FunctionEmitter. */
  protected abstract func(params: ast.Parameter[], body: ast.BlockStatement): [string, string]

  protected abstract element(node: ast.ElementExpression): string

  protected abstract changesState(body: ast.Expression): boolean

  protected abstract zeroValue(type: ast.TypeNode): string | null

  protected decoratorValue(node: ast.DecoratorMember): string {
    return decoratedName(node.decorator.name, node.member.name)
  }

  protected observedReceiver(_node: ast.Expression, receiver: string): string {
    return receiver
  }

  protected abstract operator(node: ast.BinaryExpression | ast.UnaryExpression): [string, number]
  protected abstract call(node: ast.CallExpression): string
  protected abstract traced(node: ast.Node): string
  protected abstract anonymousStruct(node: ast.StructExpression): string
  protected abstract newExpression(node: ast.NewExpression): string
  protected abstract arrayLiteral(node: ast.ArrayLiteral): string
  protected abstract conversion(node: ast.ConversionExpression): string
  protected abstract make(node: ast.MakeExpression): string
  /** The arguments of a call, after the values of type parameters it passes (type-values.ts). */
  protected abstract withTypeValues(node: ast.CallExpression, args: string): string

  protected abstract chan(node: ast.ChanExpression): string

  protected abstract streamChan(node: ast.StreamChanExpression): string

  protected abstract queue(node: ast.QueueExpression): string

  protected abstract topic(node: ast.TopicExpression): string

  /** `{ a: 1, ...b, f() { ... } }`; implemented by CallEmitter. */
  protected abstract objectLiteral(node: ast.ObjectLiteral): string

  protected abstract taggedTemplate(node: ast.TaggedTemplateExpression): string

  protected abstract go(node: ast.GoExpression): string

  protected abstract decode(node: ast.DecodeExpression): string

  protected abstract tryValue(node: ast.TryExpression): [string, number]

  protected abstract receive(node: ast.Expression, withOk: boolean): string

  /** `<-ch` that gives `[value, ok]`, in `v, ok = <-ch`. */
  protected readonly commaOk = new WeakSet<ast.Expression>()

  protected readonly partElements = new Set<ast.Expression>()

  /** In the worker module, `go` runs in the same worker (runtime.ts). */
  protected get inWorker(): boolean {
    return this.options.goroutines !== undefined && 'targets' in this.options.goroutines
  }

  protected markCommaOk(count: number, values: readonly ast.Expression[]): void {
    const [value] = values

    if (count === 2 && values.length === 1 && value?.kind === 'UnaryExpression') {
      if (value.operator === '<-') this.commaOk.add(value)
    }
  }

  /** The expression, in parentheses if it binds weaker than `minPrecedence`. */
  protected expression(node: ast.Expression, minPrecedence: number, forceParens = false): string {
    const [text, precedence] = this.expressionWithPrecedence(node)

    return precedence < minPrecedence || forceParens ? `(${text})` : text
  }

  protected expressionStatement(node: ast.Expression): string {
    const text = this.expression(node, 0)

    return startsWithObjectLiteral(node) ? `(${text})` : text
  }

  protected memberObject(node: ast.Expression, render: (node: ast.Expression) => string): string {
    const text = render(node)

    return node.kind === 'NumberLiteral' ? `(${text})` : text
  }

  protected isBuiltinError(node: ast.Expression): boolean {
    return node.kind === 'Identifier' && node.name === 'error' && this.lookup('error') === undefined
  }

  protected componentNamed(name: string): ast.ComponentDeclaration | undefined {
    const binding = this.lookup(name)

    return binding === undefined || binding === 'import' ? this.components.get(name) : undefined
  }

  private expressionWithPrecedence(node: ast.Expression): [string, number] {
    switch (node.kind) {
      case 'Identifier': {
        if (implicitReceivers.has(node)) return [`this.${node.name}`, POSTFIX]

        const component = this.componentNamed(node.name)

        if (component) {
          return [this.functionNames.get(component) ?? `$$${component.name.name}`, PRIMARY]
        }

        const predeclared = PREDECLARED.get(node.name)

        if (predeclared !== undefined && this.lookup(node.name) === undefined) {
          return [predeclared, PRIMARY]
        }

        return [this.isBuiltinError(node) ? 'Error' : this.name(node.name), PRIMARY]
      }

      case 'NumberLiteral':
      case 'BigIntLiteral':
      case 'StringLiteral':
        return [node.raw, PRIMARY]

      case 'RegExpLiteral':
        return [`/${node.pattern}/${node.flags}`, PRIMARY]

      case 'TemplateLiteral':
        return [this.template(node), PRIMARY]

      case 'BooleanLiteral':
        return [String(node.value), PRIMARY]

      case 'NullLiteral':
        return ['null', PRIMARY]

      case 'DecoratorMember':
        return [this.decoratorValue(node), PRIMARY]

      case 'ThisExpression':
        return ['this', PRIMARY]

      case 'AsExpression': {
        const type = this.options.types?.get(node)

        if (type?.kind === 'number' && type.integer) {
          if (this.safeInteger(node)) {
            // Keep literal receivers legal in JS, e.g. (12 as int32).toString().
            if (node.expression.kind === 'NumberLiteral')
              return [`(${node.expression.raw})`, PRIMARY]

            return this.expressionWithPrecedence(node.expression)
          }

          return [
            `$$checkInteger(${this.expression(node.expression, ARROW)}, "${type.integer}")`,
            POSTFIX,
          ]
        }

        return this.expressionWithPrecedence(node.expression)
      }

      case 'NonNullExpression':
        return this.expressionWithPrecedence(node.expression)

      case 'TaggedTemplateExpression':
        return [this.taggedTemplate(node), POSTFIX]

      case 'RangeExpression':
        return [
          `$$numbers(${this.expression(node.from, ARROW)}, ${this.expression(node.to, ARROW)})`,
          POSTFIX,
        ]

      case 'SuperExpression':
        return ['super', PRIMARY]

      case 'ArrayLiteral': {
        const text = this.arrayLiteral(node)

        return [text, text.startsWith('[') ? PRIMARY : POSTFIX]
      }

      case 'ObjectLiteral':
        return [this.objectLiteral(node), PRIMARY]

      case 'QuoteExpression':
      case 'SpliceExpression':
      case 'ComptimeExpression':
        throw new Error('unexpanded comptime block')

      case 'FuncExpression': {
        const [params, body] = this.func(node.params, node.body)

        if (isIterator(node.params)) {
          return usesThis(node.body)
            ? [`function* () ${body}.bind(this)`, POSTFIX]
            : [`function* () ${body}`, PRIMARY]
        }

        return [`${node.async ? 'async ' : ''}(${params}) => ${body}`, ARROW]
      }

      case 'ArrowFunction':
        return [this.arrowFunction(node), ARROW]

      case 'ChanExpression':
        return [this.chan(node), POSTFIX]

      case 'StreamChanExpression':
        return [this.streamChan(node), POSTFIX]

      case 'QueueExpression':
        return [this.queue(node), POSTFIX]

      case 'TopicExpression':
        return [this.topic(node), POSTFIX]

      case 'GoExpression':
        return [this.go(node), POSTFIX]

      case 'DecodeExpression':
        return [this.decode(node), POSTFIX]

      case 'TryExpression':
        return this.tryValue(node)

      case 'UnaryExpression':
      case 'BinaryExpression':
        return this.operator(node)

      case 'ConditionalExpression': {
        const test = this.expression(node.test, CONDITIONAL + 1)
        const [consequent, alternate] = this.withHoisting(false, () => [
          this.expression(node.consequent, ARROW),
          this.expression(node.alternate, ARROW),
        ])

        return [`${test} ? ${consequent} : ${alternate}`, CONDITIONAL]
      }

      case 'CallExpression':
        return [this.call(node), POSTFIX]

      case 'StructExpression':
        return [this.anonymousStruct(node), POSTFIX]

      case 'NewExpression':
        return [this.newExpression(node), POSTFIX]

      case 'ConversionExpression':
        return [this.conversion(node), POSTFIX]

      case 'MakeExpression':
        return [this.make(node), POSTFIX]

      case 'MemberExpression': {
        const object = this.memberObject(node.object, (o) => this.expression(o, POSTFIX))

        return [
          `${this.observedReceiver(node, object)}${node.optional ? '?.' : '.'}${node.property.name}`,
          POSTFIX,
        ]
      }

      case 'IndexExpression': {
        const object = this.memberObject(node.object, (o) => this.expression(o, POSTFIX))
        const index = this.partElements.has(node) ? '$$i' : this.expression(node.index, 0)

        return [
          `${this.observedReceiver(node, object)}${node.optional ? '?.[' : '['}${index}]`,
          POSTFIX,
        ]
      }

      case 'ElementExpression':
        return [this.element(node), POSTFIX]
    }
  }

  protected elements(elements: readonly (ast.Expression | ast.SpreadElement)[]): string {
    return elements
      .map((element) =>
        element.kind === 'SpreadElement'
          ? `...${this.expression(element.argument, ARROW)}`
          : this.expression(element, ARROW),
      )
      .join(', ')
  }

  private template(node: ast.TemplateLiteral): string {
    let text = '`'

    node.quasis.forEach((quasi, i) => {
      text += quasi.raw

      const expression = node.expressions[i]

      if (expression) text += `\${${this.expression(expression, 0)}}`
    })

    return `${text}\``
  }

  private arrowFunction(node: ast.ArrowFunction): string {
    const { body } = node
    const async = node.async ? 'async ' : ''

    if (body.kind === 'BlockStatement') {
      const [params, block] = this.func(node.params, body)

      return `${async}(${params}) => ${block}`
    }

    return this.withFunction('none', node.params, () => {
      const params = this.params(node.params)

      if (containsElement(body) || this.changesState(body)) {
        // Element creation and updates after state changes need a block.
        const statement: ast.ReturnStatement = {
          kind: 'ReturnStatement',
          values: [body],
          start: body.start,
          end: body.end,
        }
        const block = this.block(() => this.statement(statement))

        return `${async}(${params}) => ${block}`
      }

      // `() => ({ ... })`: a body starting with `{` would be read as a block.
      const text = this.expression(body, ARROW, startsWithObjectLiteral(body))

      return `${async}(${params}) => ${text}`
    })
  }
}
