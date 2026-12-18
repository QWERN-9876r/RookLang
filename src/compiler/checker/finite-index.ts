import type * as ast from '../ast.ts'
import { DeclarationChecker } from './declarations.ts'
import { nullable, unionMembers, type ObjectType, type Type } from './types.ts'

// Finite key signatures are optional fields whose allowed names come from a string-literal union.

export abstract class FiniteIndexChecker extends DeclarationChecker {
  protected override fillMembers(object: ObjectType, members: readonly ast.TypeMember[]): void {
    const ordinary: ast.TypeMember[] = []
    const finite: { node: ast.IndexSignature; key: Type; type: Type; names: string[] }[] = []

    for (const member of members) {
      if (member.kind !== 'IndexSignature') {
        ordinary.push(member)
        continue
      }

      const key = this.resolveType(member.key)

      if (key.kind === 'string' || key.kind === 'number') {
        ordinary.push(member)
        continue
      }

      if (key.kind === 'unknown') continue

      const keys = unionMembers(key)
      const names = keys.flatMap((each) =>
        each.kind === 'literal' && typeof each.value === 'string' ? [each.value] : [],
      )

      if (names.length > 0 && names.length === keys.length) {
        finite.push({ node: member, key, type: this.resolveType(member.type), names })
      } else {
        this.error(
          'the key of [key]: T must be string, number, or a union of string literals, e.g. [FigureKind]: number',
          member.key,
        )
      }
    }

    super.fillMembers(object, ordinary)

    for (const { node, key, type, names } of finite) {
      if (object.finiteIndex) {
        this.error('an object type can have only one finite key signature', node.key)
        continue
      }

      if (object.index || object.members.size > 0) {
        this.error(
          'a finite key signature cannot be combined with other fields or a string map',
          node.key,
        )
        continue
      }

      object.finiteIndex = { key, type, keys: names }
      for (const name of names) {
        object.members.set(name, {
          type: nullable(type),
          method: false,
          visibility: 'public',
          owner: null,
        })
      }
    }
  }
}
