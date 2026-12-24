import type * as ast from '../ast.ts'
import type { JsOptions } from './options.ts'

// Preserve each launch site when a declaration between calls can run user
// code. Only channels made by a local const have a statically known owner.
export function stagedWorkers(
  list: readonly ast.Statement[],
  options: JsOptions,
  grouped: ReadonlyMap<ast.Statement, unknown>,
  plans: string[],
): Map<ast.GoExpression, string> {
  const result = new Map<ast.GoExpression, string>()
  const local = new Set<string>()
  const steps: { node: ast.GoExpression; name: string; slot: number | null; owner: boolean }[] = []
  const config = options.goroutines

  if (!config || !('workerUrl' in config)) return result

  const flush = () => {
    if (
      steps.length > 1 &&
      (steps.some((step) => step.owner) || steps.every((step) => step.slot !== null))
    ) {
      const plan = JSON.stringify(steps.map(({ name, slot, owner }) => [name, slot, owner]))
      let id = plans.indexOf(plan)

      if (id < 0) id = plans.push(plan) - 1
      steps.forEach(({ node }, i) => result.set(node, `$$go.s${id}[${i}]`))
    }

    steps.length = 0
  }

  for (const statement of list) {
    if (grouped.has(statement)) {
      flush()
      continue
    }

    const init =
      statement.kind === 'VariableDeclaration' && statement.values.length === 1
        ? statement.values[0]
        : undefined
    const node = statement.kind === 'ExpressionStatement' ? statement.expression : init

    if (
      statement.kind === 'VariableDeclaration' &&
      statement.keyword === 'const' &&
      statement.names.length === 1 &&
      !statement.pattern &&
      init?.kind !== 'GoExpression'
    ) {
      if (init?.kind === 'ChanExpression') local.add(statement.names[0]!.name)
      continue
    }

    if (
      node?.kind !== 'GoExpression' ||
      node.call.callee.kind !== 'Identifier' ||
      options.goroutineFacts?.snapshotCalls.get(node)
    ) {
      flush()
      continue
    }

    const name = options.goroutineTargets.get(node)

    if (!name) {
      flush()
      continue
    }

    const slot = config.kernels?.get(name)?.slot ?? null
    const owner = node.call.arguments.some(
      (arg) => arg.kind === 'Identifier' && local.has(arg.name),
    )

    steps.push({ node, name, slot, owner })
  }

  flush()

  return result
}
