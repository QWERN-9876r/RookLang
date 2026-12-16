import type * as ast from '../ast.ts'
import { mutexDefaults } from '../checker/mutex.ts'
import { implicitReceivers } from '../analysis/implicit-receivers.ts'
import { forEachChild } from '../ast/walk.ts'
import { ParallelLoopEmitter } from './parallel.ts'
import { ARROW } from './syntax.ts'

function usesReceiver(node: ast.Node): boolean {
  if (
    node.kind === 'ThisExpression' ||
    node.kind === 'SuperExpression' ||
    (node.kind === 'Identifier' && implicitReceivers.has(node))
  ) {
    return true
  }

  let found = false

  forEachChild(node, (child) => {
    found ||= usesReceiver(child)
  })

  return found
}

export abstract class StructEmitter extends ParallelLoopEmitter {
  protected abstract classBody(members: readonly ast.ClassMember[]): string

  protected fieldInitializer(member: ast.FieldDeclaration): string | null {
    if (member.value) return this.withHoisting(false, () => this.expression(member.value!, ARROW))

    return mutexDefaults.get(member) ?? (member.type ? this.zeroValue(member.type) : null)
  }

  private plainStruct(members: readonly ast.ClassMember[], prototype?: string): string | null {
    if (!members.every((member) => member.kind === 'FieldDeclaration')) return null

    const entries = members.map((member) => {
      const key = member.name.name === '__proto__' ? '["__proto__"]' : member.name.name

      return { member, entry: `${key}: ${this.fieldInitializer(member) ?? 'void 0'}` }
    })
    const parent = prototype ? [`__proto__: ${prototype}`] : []

    if (!members.some((member) => member.value && usesReceiver(member.value)))
      return `({ ${[...parent, ...entries.map(({ entry }) => entry)].join(', ')} })`

    // Field initializers can read the receiving object, including fields defined before them.
    // Using a property initializer also preserves JS's inferred name for an anonymous function.
    const body = this.block(() => {
      for (const { member, entry } of entries) {
        const key = JSON.stringify(member.name.name)

        this.line(
          `Object.defineProperty(this, ${key}, { value: ({ ${entry} })[${key}], writable: true, enumerable: true, configurable: true });`,
        )
      }

      this.line('return this;')
    })

    return `(function () ${body}).call({ ${parent.join(', ')} })`
  }

  protected structDeclaration(node: ast.ClassDeclaration, name: string, exported: string): void {
    const plain = this.plainStruct(node.members, `${name}.prototype`)
    const instance = `$$struct$${node.start}`

    if (plain === null) this.line(`class ${instance} ${this.classBody(node.members)}`)

    const factory = this.block(() => {
      const value = plain ?? `new ${instance}()`

      this.line(`const $$value = ${value};`)
      for (const member of node.members) {
        if (member.kind !== 'FieldDeclaration') continue

        const field = JSON.stringify(member.name.name)

        this.line(`if (Object.hasOwn($$fields, ${field})) $$value[${field}] = $$fields[${field}];`)
      }

      this.line('return $$value;')
    })

    this.line(`${exported}function ${name}($$fields = {}) ${factory}`)
    if (plain === null) this.line(`${name}.prototype = ${instance}.prototype;`)
    this.line(`$$structType(${name});`)
  }

  protected override anonymousStruct(node: ast.StructExpression): string {
    const instance =
      this.plainStruct(node.members) ??
      `new ($$structType(class ${this.classBody(node.members)}))()`
    const plan = this.options.snapshots?.anonymous.get(node)

    return plan
      ? `$$rememberAnonymousStruct(${instance}, () => [${plan.captures.map((name) => this.name(name)).join(', ')}])`
      : instance
  }
}
