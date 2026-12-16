import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { callSignature } from './helpers.ts'
import {
  containsTypeParam,
  nonNull,
  type FunctionType,
  type Type,
  type TypeParam,
} from './types.ts'

/** An options callback can tell a type parameter through a method it calls, such as enqueue. */
export function givenToObjectCallbacks(
  arg: ast.ObjectLiteral,
  param: Type,
  signature: FunctionType,
  inferred: ReadonlyMap<TypeParam, Type>,
): TypeParam[] {
  const target = nonNull(param)
  const open = signature.typeParams.filter((typeParam) => !inferred.has(typeParam))

  if (target.kind !== 'object' || open.length === 0) return []

  const candidates = new Set<TypeParam>()
  const blocked = new Set<TypeParam>()

  for (const property of arg.properties) {
    // A spread may write one of the fields whose type would otherwise come from its callback.
    if (property.kind === 'SpreadElement') return []

    const key = property.key.kind === 'Identifier' ? property.key.name : property.key.value
    const field = target.members.get(key)?.type
    const callback = field && callSignature(nonNull(field))
    const arrow = property.value

    if (!field) continue
    for (const typeParam of open) {
      const only = new Set([typeParam])
      const mentions = (type: Type) => containsTypeParam(type, only)

      if (!mentions(field)) continue
      if (arrow.kind !== 'ArrowFunction' || !callback || callback.results.some(mentions)) {
        blocked.add(typeParam)
        continue
      }

      arrow.params.forEach((value, i) => {
        const type = callback.params[i] ?? callback.rest

        if (!type || !mentions(type)) return

        const object = nonNull(type)
        const names = calledMembers(arrow.body, value.name.name)

        if (value.type || value.rest || object.kind !== 'object' || names === null) {
          blocked.add(typeParam)

          return
        }

        for (const name of names) {
          const member = object.members.get(name)
          const method = member && callSignature(nonNull(member.type))

          if (method && (method.params.some(mentions) || (method.rest && mentions(method.rest)))) {
            candidates.add(typeParam)
          }
        }
      })
    }
  }

  return [...candidates].filter((each) => !blocked.has(each))
}

/** A receiver that escapes could get calls from elsewhere, so those values cannot be inferred. */
function calledMembers(node: ast.Node, receiver: string): Set<string> | null {
  const names = new Set<string>()
  let escapes = false
  const visit = (child: ast.Node): void => {
    if (escapes) return
    if (child.kind === 'Identifier') {
      escapes = child.name === receiver

      return
    }

    if (child.kind === 'CallExpression' && child.callee.kind === 'MemberExpression') {
      const member = child.callee

      if (member.object.kind === 'Identifier' && member.object.name === receiver) {
        names.add(member.property.name)
        child.arguments.forEach(visit)

        return
      }
    }

    if (child.kind === 'MemberExpression') visit(child.object)
    else forEachChild(child, visit)
  }

  visit(node)

  return escapes ? null : names
}
