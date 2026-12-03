import type * as ast from '../ast.ts'
import { typedArrayOf } from '../checker/types.ts'
import { scalarLocals } from './scalar-locals.ts'
import { SimpleStatementEmitter } from './simple-statements.ts'
import { ARROW } from './syntax.ts'

/** Replaces local literals with one binding per field while writing ordinary function blocks. */
export abstract class ScalarStatementEmitter extends SimpleStatementEmitter {
  private readonly scalarFunctions = new WeakSet<object>()
  private readonly scalarDeclarations = new Map<
    ast.VariableDeclaration,
    [string, ast.Expression][]
  >()
  private readonly scalarReads = new Map<ast.Expression, string>()

  protected scalarFunctionBody(list: readonly ast.Statement[]): void {
    this.scalarFunctions.add(this.fn)
    this.withScalarLocals(list, () => this.statements(list))
  }

  protected override blockStatements(list: readonly ast.Statement[], then?: () => void): void {
    if (!then && this.scalarFunctions.has(this.fn)) {
      this.withScalarLocals(list, () => super.blockStatements(list))
    } else {
      super.blockStatements(list, then)
    }
  }

  protected override variableDeclaration(node: ast.VariableDeclaration): string {
    const fields = this.scalarDeclarations.get(node)

    return fields === undefined
      ? super.variableDeclaration(node)
      : `const ${fields.map(([name, value]) => `${name} = ${this.expression(value, ARROW)}`).join(', ')}`
  }

  protected override expression(
    node: ast.Expression,
    minPrecedence: number,
    forceParens = false,
  ): string {
    const name = this.scalarReads.get(node)

    if (name === undefined) return super.expression(node, minPrecedence, forceParens)

    return forceParens ? `(${name})` : name
  }

  private withScalarLocals(list: readonly ast.Statement[], emit: () => void): void {
    const locals = scalarLocals(list, (node) => {
      const type = this.options.types?.get(node)

      return type !== undefined && typedArrayOf(type) === null
    })

    for (const local of locals) {
      const fields = [...local.fields].map(([key, value]) => [key, this.temp(), value] as const)

      // Even unread fields are evaluated in the literal's original order.
      this.scalarDeclarations.set(
        local.declaration,
        fields.map(([, name, value]) => [name, value]),
      )

      const names = new Map(fields.map(([key, name]) => [key, name]))

      for (const [read, key] of local.reads) {
        this.scalarReads.set(read, names.get(key) ?? `(${local.length})`)
      }
    }

    try {
      emit()
    } finally {
      for (const local of locals) {
        this.scalarDeclarations.delete(local.declaration)
        for (const read of local.reads.keys()) this.scalarReads.delete(read)
      }
    }
  }
}
