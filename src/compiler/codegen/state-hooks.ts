import type * as ast from '../ast.ts'
import type { Source } from './live.ts'
import { StatementEmitter } from './statements.ts'
import { indentMore } from './syntax.ts'

/** State handlers have already been expanded and checked as ordinary Rook function bodies. */
export abstract class StateHookEmitter extends StatementEmitter {
  protected registerStateHook(node: ast.FuncDeclaration, source: Source): void {
    const hook = node.stateHook!
    const body = node.body.body

    if (!body.length) return
    if (hook.phase === 'onInit') {
      this.blockStatements(body)

      return
    }

    const hooks = (source.hooks ??= { writes: [], changes: [], after: [] })
    const lines = this.capture(() => this.blockStatements(body))
    const text =
      lines.length === 1 && body[0]?.kind === 'ExpressionStatement'
        ? lines[0]!.trimStart()
        : '{\n' + lines.join('\n') + '\n' + this.indent() + '}'

    if (hook.phase === 'afterUpdate') hooks.after.push(text)
    else if (hook.phase === 'onWrite') hooks.writes.push(text)
    else {
      if (!hooks.previous) {
        hooks.previous = this.temp()
        hooks.value = this.name(source.name)
        this.line(`let ${hooks.previous} = ${hooks.value};`)
      }

      hooks.changes.push(text)
    }
  }
}

/** The comparison is shared by every onChange handler registered for the same state. */
export function writeHooks(source: Source, indent: string): string[] {
  const hooks = source.hooks

  if (!hooks) return []
  if (!hooks.previous) return hooks.writes

  const { previous, value } = hooks
  const changes = hooks.changes.map((text) => indent + '  ' + indentMore(text)).join('\n')

  return [
    ...hooks.writes,
    `if (!Object.is(${previous}, ${value})) {\n${indent}  ${previous} = ${value};\n${changes}\n${indent}}`,
  ]
}
