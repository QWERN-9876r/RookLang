import { integerPeriod } from './periodic.ts'
import { typedArrayOf, type Type } from '../checker/types.ts'
import type * as ast from '../ast.ts'

export interface Reduction {
  args: string[]
  bound: number
  fixed: number
  initial: string
  body: string
  result: string
  arrays: string[]
  extra: string[]
  lengths: number[]
  cursors: number[]
  dynamic: number[]
  period: number
  weight: number
}

export function local(node: ast.Statement) {
  if (
    node.kind !== 'VariableDeclaration' ||
    node.pattern ||
    node.names.length !== 1 ||
    node.values.length !== 1 ||
    (node.keyword !== 'const' && node.keyword !== 'let') ||
    node.names[0]!.name === '_'
  )
    return

  return { keyword: node.keyword, name: node.names[0]!.name, value: node.values[0]! }
}

function range(node: ast.Statement) {
  if (
    node.kind !== 'ForInStatement' ||
    node.go ||
    node.key ||
    node.withKey ||
    node.iterable.kind !== 'RangeExpression' ||
    node.iterable.from.kind !== 'NumberLiteral' ||
    node.iterable.from.value !== 0 ||
    node.value.name === '_'
  )
    return

  return { index: node.value.name, to: node.iterable.to, statements: node.body.body }
}

// The only mutable locations are the private accumulators and dense array
// literals. Keep them across checkpoints, never clone an array from the caller.
export function reduction(
  nodes: ast.Statement[],
  args: string[],
  types: WeakMap<ast.Expression, Type>,
): Reduction | undefined {
  const last = nodes.at(-1)

  if (nodes.length < 3 || last?.kind !== 'ReturnStatement' || last.values.length !== 1) return

  const loop = range(nodes.at(-2)!)

  if (!loop) return

  const bound = loop.to.kind === 'Identifier' ? args.indexOf(loop.to.name) : -1
  const fixed = loop.to.kind === 'NumberLiteral' ? loop.to.value : 0

  if (bound < 0 && (!Number.isSafeInteger(fixed) || fixed <= 0)) return

  const names = new Map(args.map((name, i) => [name, `$$a[${i}]`]))
  const counters = new Map<string, number>()
  const buffers = new Map<string, { slot: number; length: number; arg?: number }>()
  const arrays: string[] = []
  const extra: string[] = []
  const lengths: number[] = []
  const cursors = new Set<number>()
  const sums = new Set<string>()
  let initial = ''
  const dynamic: number[] = []
  let weight = 1

  function available(name: string) {
    return !names.has(name) && !buffers.has(name)
  }

  for (const node of nodes.slice(0, -2)) {
    const init = local(node)

    if (!init || !available(init.name)) return

    const { name, value } = init

    if (value.kind === 'ArrayLiteral') {
      const elements: string[] = []

      for (const item of value.elements) {
        if (item.kind !== 'NumberLiteral') return
        elements.push(item.raw)
      }

      buffers.set(name, { slot: arrays.length, length: elements.length })
      arrays.push(`[${elements.join(', ')}]`)
    } else if (
      value.kind === 'MakeExpression' &&
      !value.shared &&
      value.length?.kind === 'Identifier'
    ) {
      const arg = args.indexOf(value.length.name)
      const type = types.get(value)
      const ctor = type && typedArrayOf(type)

      if (arg < 0 || (ctor !== 'Float64Array' && ctor !== 'Float32Array')) return
      buffers.set(name, { slot: arrays.length, length: 0, arg })
      lengths.push(arg)
      arrays.push(`new ${ctor}($$a[${arg}])`)
    } else if (init.keyword === 'let' && value.kind === 'NumberLiteral') {
      names.set(name, sums.size ? `$$sum${sums.size}` : '$$sum')
      if (sums.size) extra.push(value.raw)
      else initial = value.raw
      sums.add(name)
    } else return
  }

  if (!initial || !available(loop.index)) return

  // An out-of-bounds lookup could observe a prototype getter. Only prove
  // literal indices, bounded loop variables and their positive remainders.
  function cell(node: ast.IndexExpression) {
    if (node.optional || node.object.kind !== 'Identifier') return

    const buffer = buffers.get(node.object.name)

    if (!buffer) return

    const i = node.index

    if (buffer.arg !== undefined) {
      const length = args[buffer.arg]

      if (i.kind === 'Identifier' && counters.get(i.name) === -buffer.arg - 1)
        return `$$buffers[${buffer.slot}][${names.get(i.name)}]`
      if (
        i.kind === 'BinaryExpression' &&
        i.operator === '%' &&
        i.left.kind === 'Identifier' &&
        counters.has(i.left.name) &&
        i.right.kind === 'Identifier' &&
        i.right.name === length
      ) {
        if (names.get(i.left.name) === '$$i') {
          cursors.add(buffer.arg)

          return `$$buffers[${buffer.slot}][$$cursor${buffer.arg}]`
        }

        return `$$buffers[${buffer.slot}][${names.get(i.left.name)} % $$a[${buffer.arg}]]`
      }

      return
    }

    if (
      i.kind === 'NumberLiteral' &&
      Number.isSafeInteger(i.value) &&
      i.value >= 0 &&
      i.value < buffer.length
    )
      return `$$buffers[${buffer.slot}][${i.raw}]`
    if (
      i.kind === 'Identifier' &&
      (counters.get(i.name) ?? -1) >= 0 &&
      (counters.get(i.name) ?? Infinity) <= buffer.length
    )
      return `$$buffers[${buffer.slot}][${names.get(i.name)}]`
    if (
      i.kind === 'BinaryExpression' &&
      i.operator === '%' &&
      i.left.kind === 'Identifier' &&
      counters.has(i.left.name) &&
      i.right.kind === 'NumberLiteral' &&
      Number.isSafeInteger(i.right.value) &&
      i.right.value > 0 &&
      i.right.value <= buffer.length
    )
      return `$$buffers[${buffer.slot}][${names.get(i.left.name)} % ${i.right.raw}]`

    return undefined
  }

  function expr(node: ast.Expression): string | undefined {
    if (node.kind === 'NumberLiteral') return node.raw
    if (node.kind === 'Identifier') return names.get(node.name)
    if (node.kind === 'IndexExpression') return cell(node)
    if (node.kind === 'BinaryExpression' && ['+', '-', '*', '/', '%'].includes(node.operator)) {
      const left = expr(node.left),
        right = expr(node.right)

      if (left && right) return `(${left} ${node.operator} ${right})`
    }

    return undefined
  }

  function condition(node: ast.Expression): string | undefined {
    if (node.kind !== 'BinaryExpression') return

    const op = node.operator
    const logical = op === '&&' || op === '||'

    if (!logical && !['<', '>', '<=', '>=', '==', '!='].includes(op)) return

    const render = logical ? condition : expr
    const left = render(node.left),
      right = render(node.right)

    if (left && right) return `(${left} ${op === '==' || op === '!=' ? op + '=' : op} ${right})`

    return undefined
  }

  function block(statements: ast.Statement[], factor: number): string | undefined {
    const lines: string[] = []

    for (const node of statements) {
      if (node.kind === 'IfStatement') {
        if (node.init) return

        const test = condition(node.condition)
        const yes = block(node.consequent.body, factor)
        const alt = node.alternate
        const no = alt ? block(alt.kind === 'IfStatement' ? [alt] : alt.body, factor) : ''

        if (!test || yes === undefined || no === undefined) return
        lines.push(`if ${test} { ${yes} }${no ? ' else { ' + no + ' }' : ''}`)
        continue
      }

      const inner = range(node)

      if (inner) {
        if (!available(inner.index)) return

        const to = inner.to
        const arg = to.kind === 'Identifier' ? args.indexOf(to.name) : -1
        const n = to.kind === 'NumberLiteral' ? to.value : 1

        if (
          (arg < 0 && to.kind !== 'NumberLiteral') ||
          !Number.isSafeInteger(n) ||
          n < 1 ||
          factor * n > 65536
        )
          return
        if (arg >= 0) dynamic.push(arg)

        const limit = arg < 0 ? String(n) : `$$a[${arg}]`
        const counter = `$$i${counters.size}`

        names.set(inner.index, counter)
        counters.set(inner.index, arg < 0 ? n : -arg - 1)

        const body = block(inner.statements, factor * n)

        names.delete(inner.index)
        counters.delete(inner.index)
        if (!body) return
        lines.push(`for (let ${counter} = 0; ${counter} < ${limit}; ${counter}++) { ${body} }`)
        continue
      }

      if (
        node.kind !== 'AssignmentStatement' ||
        node.targets.length !== 1 ||
        node.values.length !== 1 ||
        !['=', '+=', '-=', '*=', '/=', '%='].includes(node.operator)
      )
        return

      const target = node.targets[0]!
      const dest =
        target.kind === 'Identifier' && sums.has(target.name)
          ? names.get(target.name)
          : target.kind === 'IndexExpression'
            ? cell(target)
            : undefined
      const value = expr(node.values[0]!)

      if (!dest || !value) return
      weight = Math.max(weight, factor)
      lines.push(`${dest} ${node.operator} ${value};`)
    }

    return lines.join(' ')
  }

  names.set(loop.index, '$$i')
  counters.set(loop.index, bound < 0 ? fixed : -bound - 1)

  const body = block(loop.statements, 1)

  names.delete(loop.index)
  counters.delete(loop.index)

  const result = expr(last.values[0]!)

  if (!body || !result || (bound < 0 && !dynamic.length && fixed * weight < 65536)) return

  const period = integerPeriod(loop.statements, loop.index, [initial, ...extra], arrays.length)

  return {
    args,
    bound,
    fixed,
    initial,
    body,
    result,
    arrays,
    weight,
    dynamic,
    extra,
    lengths,
    cursors: [...cursors],
    period,
  }
}
