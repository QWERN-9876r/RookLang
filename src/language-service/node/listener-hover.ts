import type * as ast from '../../compiler/ast.ts'
import { listenerOverloads } from '../../compiler/checker/event-listeners.ts'
import { callSignature, signaturesOf } from '../../compiler/checker/helpers.ts'
import type { SymbolAt } from '../../compiler/checker/navigation.ts'
import { typeToString, UNKNOWN, type Type } from '../../compiler/checker/types.ts'
import { forEachChild } from '../../compiler/ast/walk.ts'

/** Displays the event overload for a call, or the general string overload for a bare method. */
export function listenerHover(
  program: ast.Program,
  symbol: SymbolAt,
  types: WeakMap<ast.Expression, Type>,
): string | undefined {
  const { signature, name } = symbol

  if (!signature || !signaturesOf(signature).some((each) => each.eventTypes)) return undefined

  const call = callAt(program, name)
  const overloads = call
    ? listenerOverloads(signature, call.arguments, (id) => types.get(id) ?? UNKNOWN)
    : signaturesOf(signature)
  const argument = call?.arguments[1]
  const listener = argument && argument.kind !== 'SpreadElement' ? types.get(argument) : undefined
  const named =
    !listener || callSignature(listener)
      ? overloads.find((each) => each.eventTypes && each.typeParams.length === 0)
      : undefined
  const shown = named ?? overloads.find((each) => !each.eventTypes)

  return shown && typeToString(shown)
}

function callAt(node: ast.Node, name: ast.Identifier): ast.CallExpression | undefined {
  if (name.start < node.start || name.end > node.end) return undefined
  if (
    node.kind === 'CallExpression' &&
    (node.callee === name ||
      (node.callee.kind === 'MemberExpression' && node.callee.property === name))
  ) {
    return node
  }

  let found: ast.CallExpression | undefined

  forEachChild(node, (child) => {
    found ??= callAt(child, name)
  })

  return found
}
