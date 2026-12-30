import type * as ast from '../ast.ts'
import { hasComponentUses } from '../markup/browser-context.ts'
import { inlinePackages, type ModulePackages } from '../analysis/inline-packages.ts'
import type { ModuleExports } from './context.ts'
import { ClassMemberChecker } from './class-members.ts'
import { isSuperCall, assignsField } from './helpers.ts'
import { notCopied } from './transfer.ts'
import {
  explainMismatch,
  findClassMember,
  hasZeroValue,
  isAssignable,
  isSubclass,
  typeToString,
  UNKNOWN,
  type ClassInfo,
  type Type,
} from './types.ts'

// Classes: their base class and members, method bodies, overrides and `implements`; and the declarations a module exports.

export abstract class ClassChecker extends ClassMemberChecker {
  protected override ensureClassResolved(info: ClassInfo): void {
    const resolve = this.unresolvedClasses.get(info)

    if (!resolve || this.resolvingClasses.has(info)) return
    this.resolvingClasses.add(info)
    try {
      resolve()
    } finally {
      this.resolvingClasses.delete(info)
      this.unresolvedClasses.delete(info)
    }
  }

  /** Resolves the base class and the types of all members (but does not check method bodies). */
  protected override resolveClass(node: ast.ClassDeclaration, info: ClassInfo): void {
    this.withTypeParams(info.typeParams, node.typeParams, () =>
      this.resolveClassMembers(node, info),
    )
  }

  protected resolveClassMembers(node: ast.ClassDeclaration, info: ClassInfo): void {
    if (node.superClass) {
      const base = this.checkValue(node.superClass)
      const baseParams = base.kind === 'classValue' ? base.info.typeParams : []

      if (base.kind === 'classValue' && base.info.struct) {
        this.error(
          `cannot extend ${base.info.name}: a struct does not support inheritance`,
          node.superClass,
        )
      } else if (base.kind === 'classValue' && baseParams.some((param) => !param.default)) {
        // The base is a value, as in JS, so it has no type arguments: `extends Stack<number>` cannot be written.
        this.error(
          `cannot extend the generic class "${base.info.name}": generic base classes are not supported`,
          node.superClass,
        )
        info.untypedBase = true
      } else if (base.kind === 'classValue') {
        this.ensureClassResolved(base.info)
        if (this.resolvingClasses.has(base.info) || isSubclass(base.info, info)) {
          this.error(`class "${info.name}" cannot extend itself`, node.superClass)
        } else {
          info.superClass = base.info
          // A generic class from a `.d.ts` whose parameters all have defaults.
          if (baseParams.length > 0) info.superArgs = baseParams.map((param) => param.default!)
        }
      } else if (base.kind === 'any') {
        info.untypedBase = true
      } else if (base.kind !== 'unknown') {
        this.error(`cannot extend ${typeToString(base)}: it is not a class`, node.superClass)
      }
    }

    if (node.data) this.checkDataBase(node, info)
    info.abstract = node.abstract === true

    for (const member of node.members) {
      switch (member.kind) {
        case 'FieldDeclaration': {
          const declared = member.type ? this.resolveType(member.type) : null
          let type = declared ?? UNKNOWN
          const { value } = member

          if (value) {
            const valueType = this.withClass({ info, isStatic: member.isStatic }, () =>
              this.checkValue(value, declared),
            )

            if (declared) this.expectAssignable(valueType, declared, value)
            else type = this.inferredType(valueType, value)
          }

          // The fields of a data class are what goes to another thread.
          const reason = node.data && !member.isStatic ? notCopied(type) : null

          if (reason !== null) {
            this.error(
              `the fields of a data class go to other threads as copies: ${reason}`,
              member.type ?? member.name,
            )
          }

          this.declareMember(info, member.isStatic, member.name, {
            type,
            method: false,
            visibility: member.visibility,
            owner: info,
            ...(member.readonly ? { readonly: true } : {}),
          })
          break
        }

        case 'MethodDeclaration':
          if (member.accessor) {
            this.declareAccessor(info, member, member.accessor)
            break
          }

          this.declareMember(info, member.isStatic, member.name, {
            type: this.signature(member.params, member.results, member.async),
            method: true,
            visibility: member.visibility,
            owner: info,
            ...(member.abstract ? { abstract: true } : {}),
          })
          break

        case 'ConstructorDeclaration':
          if (info.ctor) this.error('a class can have only one constructor', member)
          info.ctor = this.signature(member.params, [])
          info.ctorVisibility = member.visibility
          this.declareParamProperties(member, info, info.ctor)
          break
      }
    }

    if (node.struct) this.resolveStructFields(node.members, info)
  }

  /** A data class extends only a data class: its fields go with it, and its class is restored. */
  private checkDataBase(node: ast.ClassDeclaration, info: ClassInfo): void {
    const base = info.superClass

    if (info.untypedBase) {
      this.error(
        'a data class cannot extend a class of JS: its copy in another thread could not get the class back',
        node.superClass!,
      )
    } else if (base && base.data !== true) {
      this.error(
        `a data class extends only a data class: mark ${base.name} as one, e.g. data class ${base.name}`,
        node.superClass!,
      )
    }
  }

  /** Method bodies and the checks that need every member of the class. */
  protected override checkClassBodies(node: ast.ClassDeclaration, info: ClassInfo): void {
    this.withTypeParams(info.typeParams, null, () => this.checkClassMembers(node, info))
  }

  protected checkClassMembers(node: ast.ClassDeclaration, info: ClassInfo): void {
    let constructorNode: ast.ConstructorDeclaration | null = null

    for (const member of node.members) {
      if (member.kind === 'MethodDeclaration') {
        const { body } = member
        const type = member.accessor
          ? this.accessorSignatures.get(member)
          : (member.isStatic ? info.statics : info.members).get(member.name.name)?.type

        if (type?.kind !== 'function') continue
        if (body) {
          this.withClass({ info, isStatic: member.isStatic }, () =>
            this.checkFunction(member.params, type, type.results, body, { async: member.async }),
          )
        }

        this.checkOverride(info, member)
        if (member.accessor) this.checkAccessorOverride(info, member.name, member.isStatic)
      } else if (member.kind === 'ConstructorDeclaration' && info.ctor) {
        constructorNode = member

        const type = info.ctor

        this.withClass({ info, isStatic: false }, () =>
          this.checkFunction(member.params, type, [], member.body, { isConstructor: true }),
        )

        const derived = info.superClass !== null || info.untypedBase

        if (derived && !member.body.body.some(isSuperCall)) {
          this.error('the constructor of a derived class must call super(...)', member)
        }
      }
    }

    this.checkAbstract(node, info)

    // Fields without a zero value must get one at once or in the constructor.
    for (const member of node.members) {
      if (member.kind !== 'FieldDeclaration') continue
      this.checkAccessorOverride(info, member.name, member.isStatic)
      if (member.isStatic || member.value) continue

      const type = info.members.get(member.name.name)?.type

      if (!type || hasZeroValue(type)) continue
      if (constructorNode && assignsField(constructorNode.body, member.name.name)) continue
      this.error(
        `field "${member.name.name}" needs a value: ${typeToString(type)} has no zero value, ` +
          'so initialize it here or assign it in the constructor',
        member.name,
      )
    }

    for (const reference of node.implements) {
      const target = this.resolveTypeName(reference.name, reference.typeArgs)

      if (target.kind === 'unknown') continue
      if (target.kind !== 'object' && target.kind !== 'class') {
        this.error(`cannot implement ${typeToString(target)}: it is not an interface`, reference)
      } else if (!isAssignable(info.instance, target)) {
        const reason = explainMismatch(info.instance, target)

        this.error(
          `class "${info.name}" does not implement ${typeToString(target)}${reason ? `: ${reason}` : ''}`,
          reference,
        )
      }
    }
  }

  protected checkOverride(info: ClassInfo, method: ast.MethodDeclaration): void {
    if (!info.superClass) return

    const base = findClassMember(info.superClass, method.name.name, method.isStatic)
    const own = (method.isStatic ? info.statics : info.members).get(method.name.name)

    if (!base || !own || isAssignable(own.type, base.type)) return
    this.error(
      `"${method.name.name}" overrides ${base.owner?.name ?? info.superClass.name}.${method.name.name} ` +
        `with an incompatible type: ${typeToString(own.type)} instead of ${typeToString(base.type)}`,
      method.name,
    )
  }

  private packages: ModulePackages | null = null

  /** What other modules need to inline the exported components and decorators of this one. */
  protected modulePackages(): ModulePackages {
    return (this.packages ??= inlinePackages(this.program))
  }

  /** The top-level declarations, and those of them that are exported. */
  protected collectDeclarations(): { exports: ModuleExports; declarations: ModuleExports } {
    const exports: ModuleExports = {
      values: new Map(),
      types: new Map(),
      decorators: new Map(),
      components: new Map(),
      shared: new Set(),
    }
    const declarations: ModuleExports = { values: new Map(), types: new Map() }
    const valueOf = (name: string) => this.moduleScope.values.get(name)?.type ?? UNKNOWN
    const typeOf = (name: string) => {
      const entry = this.moduleScope.types.get(name)

      if (!entry) return UNKNOWN

      return entry.kind === 'alias' ? this.resolveAlias(entry) : entry
    }
    const add = (exported: boolean, kind: 'values' | 'types', name: string, type: Type) => {
      declarations[kind].set(name, type)
      if (exported) exports[kind].set(name, type)
    }

    for (const statement of this.program.body) {
      switch (statement.kind) {
        case 'FuncDeclaration':
          add(statement.exported, 'values', statement.name.name, valueOf(statement.name.name))
          break

        case 'VariableDeclaration':
          for (const name of statement.names) {
            add(statement.exported, 'values', name.name, valueOf(name.name))
            if (statement.exported && statement.keyword === 'state') exports.shared!.add(name.name)
          }

          break

        case 'StoreDeclaration':
        case 'ClassDeclaration':
          add(statement.exported, 'values', statement.name.name, valueOf(statement.name.name))
          add(statement.exported, 'types', statement.name.name, typeOf(statement.name.name))
          break

        case 'InterfaceDeclaration':
        case 'TypeAliasDeclaration':
          add(statement.exported, 'types', statement.name.name, typeOf(statement.name.name))
          break

        case 'ComponentDeclaration': {
          const info = this.moduleScope.values.get(statement.name.name)?.component

          if (statement.exported && info?.node === statement) {
            const found = this.modulePackages().components.get(info.node.name.name) ?? null
            // Code that reads state another module shares listens to it here, so it stays here.
            const shared = found?.moduleNames.some(
              (name) => this.moduleScope.values.get(name)?.shared !== undefined,
            )

            const context =
              this.options.server !== true &&
              [...(found?.components.values() ?? [])].some(
                (component) =>
                  component.needs?.length ||
                  (component.decorators.length && hasComponentUses(component.body)),
              )

            info.inline = shared || context ? null : found
            info.expressionTypes = this.checkedTypes
            exports.components!.set(statement.name.name, info)
          }

          break
        }

        case 'DecoratorDeclaration': {
          const info = this.decorators.get(statement.name.name)

          if (statement.exported && info?.node === statement) {
            exports.decorators!.set(statement.name.name, info)
          }

          break
        }

        default:
          break
      }
    }

    // `export { Rows } from "./rows.rk"`: the names of another module, as it exports them.
    for (const kind of ['values', 'types', 'decorators', 'components'] as const) {
      for (const [name, value] of this.reexported[kind] ?? []) {
        ;(exports[kind] as Map<string, unknown>).set(name, value)
      }
    }

    if (this.reexported.comptimeDecorators)
      exports.comptimeDecorators = this.reexported.comptimeDecorators
    for (const name of this.reexported.shared ?? []) exports.shared!.add(name)

    return { exports, declarations }
  }
}
