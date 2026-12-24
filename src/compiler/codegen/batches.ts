import type * as ast from '../ast.ts'
import type { ComputeEntry } from '../analysis/worker-plan.ts'
import { implicitReceivers } from '../analysis/implicit-receivers.ts'
import { ParallelLoopEmitter } from './parallel.ts'
import { stagedWorkers } from './staged-workers.ts'
import { ARROW } from './syntax.ts'

interface Launch extends ComputeEntry {
  node: ast.GoExpression
  name: string
  binding?: ast.VariableDeclaration
}

interface Group {
  launches: Launch[]
  guards: Set<string>
  bridge?: { declaration: ast.VariableDeclaration; index: number }
}

// Only local reads and numeric arithmetic may cross a launch. The guards
// matter for callers from JS: even a typed parameter can have a valueOf.
export abstract class BatchEmitter extends ParallelLoopEmitter {
  protected readonly batchPlans: string[] = []
  protected readonly stagePlans: string[] = []
  private stages = new Map<ast.GoExpression, string>()

  protected override go(node: ast.GoExpression): string {
    const stage = this.stages.get(node)
    const dispatch = this.options.dispatch?.get(node)

    if (
      dispatch?.startsWith('$$go.c') &&
      dispatch.endsWith('.wait') &&
      node.call.callee.kind === 'Identifier' &&
      node.call.arguments.length === 2 &&
      node.call.arguments.every((arg) => arg.kind !== 'SpreadElement') &&
      !this.options.goroutineFacts?.snapshotCalls.get(node)
    ) {
      const name = this.options.goroutineTargets.get(node)

      return `${dispatch.replace(/\.wait$/, '.pair')}(${JSON.stringify(name)}, ${this.elements(node.call.arguments)})`
    }

    return stage ? `${stage}([${this.elements(node.call.arguments)}])` : super.go(node)
  }

  private readonly groups = new Map<ast.Statement, Group>()

  private launch(statement: ast.Statement): Launch | undefined {
    const binding = statement.kind === 'VariableDeclaration' ? statement : undefined

    if (
      binding &&
      (binding.keyword !== 'const' ||
        binding.exported ||
        binding.pattern ||
        binding.names.length !== 1 ||
        binding.names[0]!.name === '_' ||
        binding.values.length !== 1)
    )
      return

    const node =
      statement.kind === 'ExpressionStatement' ? statement.expression : binding?.values[0]
    const config = this.options.goroutines

    if (
      node?.kind !== 'GoExpression' ||
      node.call.callee.kind !== 'Identifier' ||
      !config ||
      !('workerUrl' in config) ||
      this.options.goroutineFacts?.snapshotCalls.get(node)
    )
      return

    const name = this.options.goroutineTargets.get(node)
    const kernel = name && config.kernels?.get(name)

    if (
      !kernel ||
      kernel.kind === 'part' ||
      node.call.arguments.length !== kernel.arity ||
      this.options.dispatch?.get(node) !== `$$go.c${kernel.slot}`
    )
      return

    return { ...kernel, name, node, ...(binding && { binding }) }
  }

  private plan(launches: Launch[]): string {
    const entries = launches.map(({ name, slot, arity, kind, binding }) => [
      name,
      slot,
      arity,
      kind,
      !!binding,
    ])
    const plan = JSON.stringify(entries)
    let id = this.batchPlans.indexOf(plan)

    if (id < 0) id = this.batchPlans.push(plan) - 1

    return `$$go.b${id}`
  }

  protected override forInStatement(node: ast.ForInStatement): void {
    if (
      this.options.types &&
      !node.go &&
      !node.key &&
      !node.label &&
      node.iterable.kind === 'RangeExpression' &&
      node.body.body.length === 1 &&
      !this.options.trace &&
      !this.options.profileFile
    ) {
      const job = this.launch(node.body.body[0]!)
      const input = job?.node.call.arguments[0]

      if (
        job &&
        !job.binding &&
        job.arity === 1 &&
        input?.kind === 'Identifier' &&
        input.name === node.value.name &&
        input.name !== '_'
      ) {
        const { from, to } = node.iterable

        this.line(
          `${this.plan([job])}.range(${this.expression(from, ARROW)}, ${this.expression(to, ARROW)});`,
        )

        return
      }
    }

    super.forInStatement(node)
  }

  protected override statements(list: readonly ast.Statement[]): void {
    const config = this.options.goroutines

    if (
      !config ||
      !('workerUrl' in config) ||
      !config.schedule ||
      this.options.trace ||
      this.options.profileFile ||
      !this.options.types ||
      list.length < 2
    )
      return super.statements(list)

    const known = new Set<string>()
    const output: ast.Statement[] = []

    for (let i = 0; i < list.length; i++) {
      const statement = list[i]!

      output.push(statement)

      const group = this.group(list, i, known)

      if (group) {
        this.groups.set(statement, group)
        i += group.launches.length - 1
        if (group.bridge) {
          known.add(group.bridge.declaration.names[0]!.name)
          i++
        }
      } else if (
        statement.kind === 'VariableDeclaration' &&
        ['const', 'let'].includes(statement.keyword)
      ) {
        for (const id of statement.names) known.add(id.name)
      }
    }

    const outer = this.stages

    this.stages = stagedWorkers(output, this.options, this.groups, this.stagePlans)
    try {
      super.statements(output)
    } finally {
      this.stages = outer
      for (const statement of output) this.groups.delete(statement)
    }
  }

  private group(
    list: readonly ast.Statement[],
    start: number,
    known: Set<string>,
  ): Group | undefined {
    const group: Group = { launches: [], guards: new Set() }
    let bridgeName: string | undefined
    const safe = (arg: ast.Expression | ast.SpreadElement, numeric = false): boolean => {
      if (arg.kind === 'NumberLiteral') return true
      if (arg.kind === 'BooleanLiteral' || arg.kind === 'StringLiteral') return !numeric
      if (arg.kind === 'BinaryExpression' && ['+', '-', '*', '/', '%'].includes(arg.operator))
        return safe(arg.left, true) && safe(arg.right, true)
      if (arg.kind !== 'Identifier' || implicitReceivers.has(arg) || arg.name === '_') return false
      if (arg.name === bridgeName) return true

      const binding = this.lookup(arg.name)

      if (!known.has(arg.name) && binding !== 'param' && binding !== 'loop') return false

      const name = this.name(arg.name)

      const number = `typeof ${name} === "number"`

      if (numeric) group.guards.delete(`$$primitive(${name})`)
      if (!group.guards.has(number)) group.guards.add(numeric ? number : `$$primitive(${name})`)

      return true
    }

    for (let i = start; i < list.length && group.launches.length < 64; i++) {
      const statement = list[i]!
      const job = this.launch(statement)
      const before = new Set(group.guards)

      if (job && job.node.call.arguments.every((arg) => safe(arg))) {
        group.launches.push(job)
        continue
      }

      group.guards = before
      if (
        !job &&
        !group.bridge &&
        group.launches.length &&
        group.launches.every((j) => !j.binding) &&
        statement.kind === 'VariableDeclaration' &&
        statement.keyword === 'const' &&
        !statement.exported &&
        !statement.pattern &&
        statement.names.length === 1 &&
        statement.names[0]!.name !== '_' &&
        statement.values.length === 1 &&
        statement.values[0]!.kind === 'BinaryExpression' &&
        safe(statement.values[0], true)
      ) {
        bridgeName = statement.names[0]!.name
        group.bridge = { declaration: statement, index: group.launches.length }
        continue
      }

      break
    }

    if (group.bridge?.index === group.launches.length) delete group.bridge

    return group.launches.length >= 2 ? group : undefined
  }

  protected override emitStatement(node: ast.Statement): void {
    const group = this.groups.get(node)

    if (!group) return super.emitStatement(node)

    const { launches, guards, bridge } = group
    const args = launches.flatMap((job) =>
      job.node.call.arguments.map((arg) => this.expression(arg as ast.Expression, ARROW)),
    )
    const call = `${this.plan(launches)}([${args.join(', ')}])`
    const fast = this.temp()
    const result = launches.some((job) => job.binding) ? this.temp() : ''

    this.line(`const ${fast} = ${[...guards, '!$$tracer()'].join(' && ')};`)

    const fallback = (jobs: Launch[]) => {
      if (jobs.length)
        this.line(
          `if (!${fast}) ${this.block(() => {
            for (const job of jobs) this.line(`${this.go(job.node)};`)
          })}`,
        )
    }

    if (bridge) {
      fallback(launches.slice(0, bridge.index))
      this.statement(bridge.declaration)
    }

    if (result) {
      this.line(`const ${result} = ${fast} ? ${call} : null;`)
      launches.forEach((job, i) => {
        if (job.binding) {
          const id = this.name(job.binding.names[0]!.name)

          this.commentAnchor(job.binding, () =>
            this.line(`const ${id} = ${fast} ? ${result}[${i}] : ${this.go(job.node)};`),
          )
        } else if (i >= (bridge?.index ?? 0)) fallback([job])
      })
    } else {
      this.line(`if (${fast}) ${call};`)
      fallback(launches.slice(bridge?.index ?? 0))
    }
  }
}
