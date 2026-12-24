import type * as ast from '../ast.ts'
import { declarationsOf } from './analysis.ts'

export interface PrivateSlot {
  declaration: ast.VariableDeclaration
  uses: ast.Identifier[]
  escape?: ast.CallExpression
}

// A pair of identical straight-line consumers does not need a dispatch.
// Restrict equality to plain identifier copies, updates and returns. In
// particular, two syntactically identical closures can have distinct identity.
function sameConsumer(node: ast.SelectStatement): boolean {
  const [a, b] = node.cases

  if (
    !a ||
    !b ||
    node.cases.length !== 2 ||
    a.names.length !== b.names.length ||
    a.names.some((name, i) => name.name !== b.names[i]?.name) ||
    a.body.length !== b.body.length
  )
    return false

  const same = (left: ast.Expression[], right: ast.Expression[]) =>
    left.length === right.length &&
    left.every((item, i) => {
      const other = right[i]

      return item.kind === 'Identifier' && other?.kind === 'Identifier' && item.name === other.name
    })

  return a.body.every((statement, i) => {
    const other = b.body[i]

    if (statement.kind === 'ReturnStatement' && other?.kind === 'ReturnStatement')
      return same(statement.values, other.values)

    return (
      statement.kind === 'AssignmentStatement' &&
      other?.kind === 'AssignmentStatement' &&
      statement.operator === other.operator &&
      same(statement.targets, other.targets) &&
      same(statement.values, other.values)
    )
  })
}

// A group of private channels can share a scalar when at most one message
// is live. A nonempty frontier lists mutually exclusive sends, exactly one
// of which has run. Every tracked reference must be accounted for below.
export function channelFlow(
  list: readonly ast.Statement[],
  locals: PrivateSlot[],
  builtinClose: boolean,
  assigned: ReadonlySet<string>,
) {
  const declarations = new Set<ast.VariableDeclaration>()
  const uses = new Set<ast.Expression>()
  const closes = new Set<ast.Expression>()
  const routes = new Map<ast.SendStatement, number>()
  const shared = new Set<ast.SelectStatement>()
  const choices = new Map<ast.IfStatement, [ast.SendStatement, ast.SendStatement]>()
  const selections = new Set<ast.SelectStatement>()

  for (const { declaration, uses: reads, escape } of locals) {
    const value = declaration.values[0]

    if (
      !reads.length ||
      value?.kind !== 'ChanExpression' ||
      value.element.kind !== 'TypeReference' ||
      !['number', 'bool', 'string', 'bigint'].includes(value.element.name.name)
    )
      continue
    if (escape) {
      if (
        !builtinClose ||
        escape.callee.kind !== 'Identifier' ||
        escape.callee.name !== 'close' ||
        escape.arguments.length !== 1 ||
        escape.arguments[0]?.kind !== 'Identifier' ||
        escape.arguments[0].name !== declaration.names[0]!.name
      )
        continue
      closes.add(escape)
    }

    declarations.add(declaration)
    for (const read of reads) uses.add(read)
  }

  if (!uses.size) return null

  const remaining = new Set(uses)

  type Frontier = ast.SendStatement[]

  // A range starting at a numeric literal supplies primitive values. Do not
  // forward arbitrary JS objects: receives may decode them or adopt thenables.
  function walk(body: readonly ast.Statement[], counter?: string): Frontier | null {
    let pending: Frontier = []

    if (counter && declarationsOf(body).some(([name]) => name === counter)) counter = undefined

    for (const statement of body) {
      if (statement.kind === 'SendStatement' && uses.has(statement.channel)) {
        const value = statement.value

        if (
          pending.length ||
          !(
            value.kind === 'NumberLiteral' ||
            value.kind === 'StringLiteral' ||
            value.kind === 'BigIntLiteral' ||
            value.kind === 'BooleanLiteral' ||
            (value.kind === 'Identifier' && value.name === counter)
          )
        )
          return null
        remaining.delete(statement.channel)
        pending = [statement]
        continue
      }

      if (
        statement.kind === 'IfStatement' &&
        !statement.init &&
        statement.alternate?.kind === 'BlockStatement'
      ) {
        if (pending.length) return null

        const yes = walk(statement.consequent.body, counter)
        const no = walk(statement.alternate.body, counter)

        if (!yes || !no || Boolean(yes.length) !== Boolean(no.length)) return null

        const left = statement.consequent.body
        const right = statement.alternate.body

        if (
          left.length === 1 &&
          right.length === 1 &&
          left[0]?.kind === 'SendStatement' &&
          right[0]?.kind === 'SendStatement' &&
          yes.length &&
          no.length
        )
          choices.set(statement, [left[0], right[0]])
        pending = [...yes, ...no]
        continue
      }

      if (
        statement.kind === 'ForInStatement' &&
        !statement.go &&
        statement.iterable.kind === 'RangeExpression'
      ) {
        // Empty on entry and every back edge, including the zero-trip path.
        const index = statement.value.name
        const numeric = statement.iterable.from.kind === 'NumberLiteral' && !assigned.has(index)

        if (pending.length || walk(statement.body.body, numeric ? index : undefined)?.length !== 0)
          return null
        continue
      }

      if (statement.kind === 'SelectStatement' && pending.length) {
        const names: string[] = []

        for (const { operation } of statement.cases) {
          if (!operation) continue
          if (
            operation.kind !== 'UnaryExpression' ||
            operation.argument.kind !== 'Identifier' ||
            !uses.has(operation.argument) ||
            names.includes(operation.argument.name)
          )
            return null
          remaining.delete(operation.argument)
          names.push(operation.argument.name)
        }

        // The specialized emitter handles a pair of receive operands.
        if (names.length !== 2) return null

        const common = sameConsumer(statement)

        if (common) shared.add(statement)
        for (const send of pending) {
          if (send.channel.kind !== 'Identifier') return null

          const index = names.indexOf(send.channel.name)

          if (index < 0) return null
          if (!common) routes.set(send, index)
        }

        selections.add(statement)
        pending = []
        continue
      }

      if (pending.length) {
        if (
          statement.kind !== 'AssignmentStatement' &&
          statement.kind !== 'VariableDeclaration' &&
          statement.kind !== 'ReturnStatement'
        )
          return null

        const read = statement.values[0]

        if (
          statement.values.length !== 1 ||
          read?.kind !== 'UnaryExpression' ||
          read.operator !== '<-' ||
          read.argument.kind !== 'Identifier' ||
          !uses.has(read.argument)
        )
          return null
        if (
          statement.kind === 'AssignmentStatement' &&
          !['=', '+=', '-=', '*=', '/=', '%='].includes(statement.operator)
        )
          return null

        const name = read.argument.name

        if (
          pending.some((send) => send.channel.kind !== 'Identifier' || send.channel.name !== name)
        )
          return null
        remaining.delete(read.argument)
        pending = []
      }
    }

    return pending
  }

  if (walk(list)?.length !== 0 || remaining.size) return null

  return { declarations, uses, closes, selections, routes, shared, choices }
}
