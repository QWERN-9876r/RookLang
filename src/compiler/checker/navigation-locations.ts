import { writtenNeeds } from '../analysis/context-needs.ts'
import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import type { Binding, Scope } from './context.ts'
import type { ClassInfo, Member, TypeParam } from './types.ts'

export type SymbolDeclaration = ast.Statement | ast.MethodDeclaration | ast.MethodSignature

export class NavigationLocations {
  readonly original = new WeakSet<ast.Identifier>()
  readonly declarations = new WeakMap<ast.Identifier, SymbolDeclaration>()
  readonly values = new WeakMap<Binding, ast.Identifier>()
  readonly typeParams = new WeakMap<TypeParam, ast.Identifier>()
  readonly members = new WeakMap<Member, ast.Identifier>()
  readonly decoratorImports = new Map<string, ast.Identifier>()
  private readonly types = new WeakMap<Scope, Map<string, ast.Identifier>>()
  private readonly statics = new WeakMap<ClassInfo, Map<string, ast.Identifier>>()
  private readonly instances = new WeakMap<ClassInfo, Map<string, ast.Identifier>>()

  constructor(program: ast.Program) {
    const visit = (node: ast.Node): void => {
      if (node.kind === 'Identifier') {
        this.original.add(node)

        return
      }

      if (
        node.kind === 'TypeAliasDeclaration' ||
        node.kind === 'InterfaceDeclaration' ||
        node.kind === 'ClassDeclaration' ||
        node.kind === 'FuncDeclaration' ||
        node.kind === 'MethodDeclaration' ||
        node.kind === 'MethodSignature' ||
        node.kind === 'ComponentDeclaration'
      ) {
        this.declarations.set(node.name, node)
      }

      if (
        node.kind === 'VariableDeclaration' &&
        node.keyword !== 'const' &&
        node.keyword !== 'let'
      ) {
        for (const name of node.names) this.declarations.set(name, node)
      }

      if ('typeParams' in node) node.typeParams?.forEach(visit)
      if (node.kind === 'DecoratorUse') visit(node.name)
      if (node.kind === 'DecoratorMember') {
        visit(node.decorator)
        visit(node.member)
      }

      if (node.kind === 'DecoratorDeclaration' || node.kind === 'ComponentDeclaration')
        writtenNeeds(node).forEach(visit)
      forEachChild(node, visit)
    }

    visit(program)
  }

  typeScope(scope: Scope): Map<string, ast.Identifier> {
    return ensureMap(this.types, scope)
  }

  typeName(scope: Scope, name: string): ast.Identifier | undefined {
    for (let each: Scope | null = scope; each; each = each.parent) {
      const entry = each.types.get(name)

      if (entry) {
        return entry.kind === 'param' ? this.typeParams.get(entry) : this.types.get(each)?.get(name)
      }
    }

    return undefined
  }

  classMembers(info: ClassInfo, isStatic: boolean): Map<string, ast.Identifier> {
    return ensureMap(isStatic ? this.statics : this.instances, info)
  }
}

function ensureMap<Key extends object>(
  entries: WeakMap<Key, Map<string, ast.Identifier>>,
  key: Key,
): Map<string, ast.Identifier> {
  let map = entries.get(key)

  if (!map) {
    map = new Map()
    entries.set(key, map)
  }

  return map
}
