import type * as ast from '../ast.ts'
import { mayChange } from '../analysis/methods.ts'
import { SharedStateChecker } from './shared-state.ts'
import {
  func,
  nonNull,
  property,
  UNKNOWN,
  type FunctionType,
  type ObjectType,
  type Type,
} from './types.ts'

interface Store {
  declaration: ast.StoreDeclaration
  instance: ObjectType
  factory: FunctionType
}

export abstract class StoreChecker extends SharedStateChecker {
  private readonly pendingStores = new WeakMap<object, Store>()

  protected override checkSharedMutation(node: ast.CallExpression): void {
    super.checkSharedMutation(node)

    const { callee } = node

    if (
      callee.kind === 'MemberExpression' &&
      mayChange(this.typeOfChecked(callee.object), callee.property.name)
    ) {
      const receiver = nonNull(this.typeOfChecked(callee.object))
      const member = this.findMember(receiver, callee.property.name, callee.property)

      if (
        (receiver.kind === 'object' || receiver.kind === 'class') &&
        member !== undefined &&
        member !== 'any' &&
        member.method
      )
        return

      this.checkStoreMemberWrite(callee.object, node)
    }
  }

  protected checkStoreMemberWrite(target: ast.Expression, at: ast.Node): boolean {
    let field = target

    while (field.kind === 'MemberExpression' || field.kind === 'IndexExpression') {
      const owner = nonNull(this.typeOfChecked(field.object))

      if (owner.kind === 'object' && owner.store) {
        this.error(
          `public state of ${owner.name} is read-only here; change it with a public method of the store`,
          at,
        )

        return true
      }

      field = field.object
    }

    return false
  }

  protected declareStores(statements: readonly ast.Statement[]): Store[] {
    const stores: Store[] = []

    for (const declaration of statements) {
      if (declaration.kind !== 'StoreDeclaration') continue

      const instance: ObjectType = {
        kind: 'object',
        name: declaration.name.name,
        members: new Map(),
        call: null,
        store: declaration,
      }
      const factory = func([], [instance])

      this.declareType(declaration.name, instance)
      this.declareValue(declaration.name, 'function', factory)

      const store = { declaration, instance, factory }

      stores.push(store)
      this.pendingStores.set(declaration, store)
    }

    return stores
  }

  protected resolveStoreParameters(stores: readonly Store[]): void {
    for (const { declaration, factory } of stores) {
      factory.params = declaration.params.map((param) =>
        param.type ? this.resolveType(param.type) : UNKNOWN,
      )
      factory.required = factory.params.length
    }
  }

  /** Check at the first read of an inferred member, or after module initializers. */
  protected ensureStore(type: Type): void {
    if (type.kind !== 'object' || !type.store) return

    const store = this.pendingStores.get(type.store)

    if (!store) return
    this.pendingStores.delete(type.store)

    const { declaration, instance, factory } = store
    const saved = { scope: this.scope, component: this.component, decorator: this.decorator }

    this.scope = this.moduleScope
    this.component = null
    this.decorator = null
    try {
      this.withClass(null, () =>
        this.checkFunction(declaration.params, factory, [], declaration.body, {
          inspect: (scope) => {
            for (const node of declaration.body.body) {
              if (node.kind === 'FuncDeclaration' && node.isPublic) {
                instance.members.set(node.name.name, {
                  ...property(scope.values.get(node.name.name)?.type ?? UNKNOWN),
                  method: true,
                })
              } else if (node.kind === 'VariableDeclaration' && node.isPublic) {
                for (const { name } of node.names) {
                  if (name === '_') continue

                  instance.members.set(name, {
                    ...property(scope.values.get(name)?.type ?? UNKNOWN),
                    accessor: 'get',
                    readonly: true,
                  })
                }
              }
            }
          },
        }),
      )
    } finally {
      this.scope = saved.scope
      this.component = saved.component
      this.decorator = saved.decorator
    }
  }
}
