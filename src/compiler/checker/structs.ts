import type * as ast from '../ast.ts'
import { reach } from '../analysis/goroutines.ts'
import { assignedNames, freeNames } from '../analysis/names.ts'
import { notCopied } from './transfer.ts'
import { ClassChecker } from './classes.ts'
import { mutexDefaults, mutexInitializer } from './mutex.ts'
import { anonymousWorkerStructs, fieldOnlyStructs } from './struct-snapshots.ts'
import { createClass, type ClassInfo, type Type } from './types.ts'

export abstract class StructChecker extends ClassChecker {
  protected override checkAnonymousStruct(node: ast.StructExpression): Type {
    const info = createClass('struct')
    const declaration: ast.ClassDeclaration = {
      kind: 'ClassDeclaration',
      struct: true,
      exported: false,
      data: false,
      name: { kind: 'Identifier', name: 'struct', start: node.start, end: node.start },
      typeParams: [],
      superClass: null,
      implements: [],
      members: node.members,
      start: node.start,
      end: node.end,
    }

    info.struct = true
    info.anonymousStruct = true
    if (node.members.every((member) => member.kind === 'FieldDeclaration'))
      fieldOnlyStructs.set(info, `Anonymous${node.start}`)
    this.resolveClass(declaration, info)
    this.checkClassBodies(declaration, info)
    if (!fieldOnlyStructs.has(info)) this.rememberAnonymousMethods(node, info)

    return info.instance
  }

  private rememberAnonymousMethods(node: ast.StructExpression, info: ClassInfo): void {
    const captures = new Set<string>()
    const dependencies = new Set<string>()

    for (const member of node.members) {
      if (member.kind === 'FieldDeclaration' && !member.isStatic) continue
      if (member.kind !== 'MethodDeclaration' || member.isStatic || member.accessor || !member.body)
        return

      const assigned = assignedNames(member.body)

      for (const name of freeNames({ params: member.params, body: member.body })) {
        const binding = this.lookupValue(name)

        if (!binding || binding === this.globals.values.get(name)) continue
        if (binding === this.moduleScope.values.get(name) && binding.type?.kind === 'function') {
          dependencies.add(name)
          continue
        }

        if (!binding.type || notCopied(binding.type) || assigned.has(name)) return
        captures.add(name)
      }
    }

    const reached = reach(this.program, dependencies)

    if (reached.lets.length || reached.markup) return
    anonymousWorkerStructs.set(info, {
      bindings: this.moduleScope.values,
      definition: {
        node,
        name: `$$anonymousStruct${node.start}`,
        captures: [...captures],
        dependencies: [...dependencies],
      },
    })
  }

  protected override checkStructLiteral(node: ast.NewExpression, info: ClassInfo): Type {
    const fields = node.arguments[0]

    if (!node.struct || !info.structFields || fields?.kind !== 'ObjectLiteral') {
      this.error('use a struct name followed by "{...}" to initialize a struct', node)

      return info.instance
    }

    const supplied = this.checkValue(fields, info.structFields)

    if (supplied.kind === 'object') {
      for (const field of fields.properties) {
        if (field.kind !== 'SpreadElement') continue

        const type = this.checkedTypes.get(field.argument)
        const members = type?.kind === 'object' ? type.members : []

        for (const [name] of members) {
          if (
            !info.structFields.members.has(name) &&
            info.members.get(name)?.visibility === 'private'
          ) {
            this.error(
              `cannot initialize private field "${name}" of ${info.name} from a spread`,
              field,
            )
          }
        }
      }

      const required = new Map(
        [...info.structFields.members].filter(([name]) => !info.structDefaults?.has(name)),
      )

      this.expectAssignable(supplied, { ...info.structFields, members: required }, fields)
    }

    return info.instance
  }

  protected override resolveStructFields(
    fields: readonly ast.ClassMember[],
    info: ClassInfo,
  ): void {
    const defaults = new Set<string>()
    const members = new Map(
      fields.flatMap((field) => {
        if (field.kind !== 'FieldDeclaration') return []

        const member = info.members.get(field.name.name)
        const defaultMutex = !field.value && mutexInitializer(member?.type)

        if (defaultMutex) mutexDefaults.set(field, defaultMutex)
        if (!member || field.visibility !== 'public') return []
        if (field.value || defaultMutex) defaults.add(field.name.name)

        return [[field.name.name, member] as const]
      }),
    )

    info.structFields = { kind: 'object', name: info.name, members, call: null }
    info.structDefaults = defaults
  }
}
