import { describe, decoratorType, publicMemberName } from './navigation-detail.ts'
import { writtenNeeds } from '../analysis/context-needs.ts'
import type * as ast from '../ast.ts'
import { LiteralCompletionChecker } from './literal-completion.ts'
import { NavigationLocations } from './navigation-locations.ts'
import { callSignature } from './helpers.ts'
import type {
  AliasEntry,
  Binding,
  BindingKind,
  CheckOptions,
  ComponentInfo,
  DecoratorInfo,
} from './context.ts'
import {
  typeToString,
  type ClassInfo,
  type Member,
  type ObjectType,
  type Type,
  type TypeParam,
} from './types.ts'
import type { Selection, SymbolAt, SymbolReference } from './navigation-detail.ts'
export type { SymbolAt, SymbolReference } from './navigation-detail.ts'

/** Takes declaration locations from the same bindings and scopes that the checker uses. */
export abstract class NavigationChecker extends LiteralCompletionChecker {
  private readonly locations: NavigationLocations | undefined
  protected readonly referenceIndex = new Map<number, SymbolReference>()
  private selection: Selection | undefined

  constructor(program: ast.Program, options: CheckOptions) {
    super(program, options)
    if (options.navigationAt !== undefined || options.navigationAll)
      this.locations = new NavigationLocations(program)
  }

  protected symbolAt(): SymbolAt | undefined {
    const selected = this.selection

    if (!selected) return undefined

    const { name, declaration, space } = selected
    const value = selected.detail?.()
    const detail = typeof value === 'string' ? value : describe(value)
    const signature = value && typeof value !== 'string' ? callSignature(value) : null
    const declarationNode = this.locations?.declarations.get(declaration ?? name)

    return {
      name,
      ...(detail !== undefined && { detail }),
      ...(declaration && { declaration }),
      ...(declarationNode && { declarationNode }),
      ...(signature && { signature }),
      ...(space && { space }),
    }
  }

  protected override declareValue(
    id: ast.Identifier,
    kind: BindingKind,
    type: Type | null,
  ): Binding {
    const binding = super.declareValue(id, kind, type)

    if (this.locations && id.name !== '_') {
      this.locations.values.set(binding, id)
      this.select(id, () => this.bindingType(binding), id, 'value')
    }

    return binding
  }

  protected override checkIdentifier(node: ast.Identifier): Type {
    const type = super.checkIdentifier(node)

    this.useValue(node, type)

    return type
  }

  protected override checkTarget(node: ast.Expression): Type {
    const type = super.checkTarget(node)

    if (node.kind === 'Identifier') this.useValue(node, type)

    return type
  }

  private useValue(name: ast.Identifier, type: Type): void {
    if (!this.at(name) || !this.locations) return

    const binding = this.lookupValue(name.name)

    if (!binding) return
    this.select(
      name,
      () => (type.kind === 'unknown' ? this.bindingType(binding) : type),
      this.locations.values.get(binding),
      'value',
    )
  }

  private bindingType(binding: Binding): Type | null {
    return binding.component ? this.componentValue(binding.component) : binding.type
  }

  protected override checkRefAttribute(
    attribute: ast.JsxAttribute,
    node: ast.ElementExpression,
  ): void {
    super.checkRefAttribute(attribute, node)

    const { value } = attribute

    if (value?.kind !== 'Identifier' || !this.at(value)) return

    const type = this.checkedTypes.get(value)

    if (type) this.useValue(value, type)
  }

  protected override declareType(id: ast.Identifier, entry: Type | AliasEntry): void {
    super.declareType(id, entry)
    if (!this.locations) return

    this.locations.typeScope(this.scope).set(id.name, id)
    this.select(id, () => describe(entry.kind === 'alias' ? entry.resolved : entry), id, 'type')
  }

  protected override resolveTypeName(
    name: ast.Identifier,
    args: readonly ast.TypeNode[] = [],
  ): Type {
    const type = super.resolveTypeName(name, args)

    if (this.locations && this.at(name)) {
      this.select(
        name,
        () => describe(type),
        this.locations.typeName(this.scope, name.name),
        'type',
      )
    }

    return type
  }

  protected override createTypeParams(nodes: readonly ast.TypeParameter[]): TypeParam[] {
    const params = super.createTypeParams(nodes)
    const locations = this.locations

    if (locations) {
      nodes.forEach(({ name }, i) => {
        const param = params[i]!

        locations.typeParams.set(param, name)
        this.select(
          name,
          () => (param.constraint ? `${param.name} ${typeToString(param.constraint)}` : param.name),
          name,
          'type',
        )
      })
    }

    return params
  }

  protected override declareMember(
    info: ClassInfo,
    isStatic: boolean,
    name: ast.Identifier,
    member: Member,
  ): void {
    super.declareMember(info, isStatic, name, member)
    if (!this.locations) return

    this.locations.classMembers(info, isStatic).set(name.name, name)
    this.select(
      name,
      () => describe((isStatic ? info.statics : info.members).get(name.name)?.type),
      name,
    )
  }

  protected override fillMembers(object: ObjectType, members: readonly ast.TypeMember[]): void {
    super.fillMembers(object, members)
    if (!this.locations) return

    for (const member of members) {
      if (member.kind === 'IndexSignature') continue

      const found = object.members.get(member.name.name)

      if (!found) continue
      this.locations.members.set(found, member.name)
      this.select(member.name, () => found.type, member.name)
    }
  }

  protected override findMember(
    object: Type,
    name: string,
    node: ast.NodeBase,
  ): Member | 'any' | undefined {
    const member = super.findMember(object, name, node)

    if (
      this.locations &&
      this.at(node) &&
      member &&
      member !== 'any' &&
      'kind' in node &&
      node.kind === 'Identifier'
    ) {
      const id = node as ast.Identifier
      const declaration = member.owner
        ? this.locations.classMembers(member.owner, object.kind === 'classValue').get(name)
        : this.locations.members.get(member)

      this.select(id, () => member.type, declaration)
    }

    return member
  }

  protected override checkCustomElement(node: ast.ElementExpression): Type {
    const result = super.checkCustomElement(node)
    const tag = node.tag

    if (!tag || !this.locations || !this.at(node)) return result

    const element = this.customMarkup()?.elements.get(tag.name)

    if (!element) return result
    this.select(tag, () => result)

    const { attributes, events } = this.customAttributes(element)

    for (const attr of node.attributes) {
      if (attr.kind !== 'JsxAttribute' || !this.at(attr.name)) continue
      this.select(attr.name, () => attributes.get(attr.name.name) ?? events.get(attr.name.name))
    }

    return result
  }

  protected override checkComponentUse(node: ast.ElementExpression, tag: ast.Identifier): Type {
    const result = super.checkComponentUse(node, tag)
    const locations = this.locations

    if (!locations || !this.at(node)) return result

    const binding = this.lookupValue(tag.name)
    const info = binding?.component

    if (!binding || !info) return result

    const declaration = locations.values.get(binding)

    this.select(tag, () => this.bindingType(binding), declaration, 'value')
    for (const attribute of node.attributes) {
      if (attribute.kind !== 'JsxAttribute' || !this.at(attribute.name)) continue

      const propName = attribute.name.name.replace(/^bind:/, '')
      const param = info.node.params.find((each) => each.name.name === propName)
      const type = info.props.get(propName)?.type

      this.select(
        attribute.name,
        () => describe(type),
        declaration === info.node.name ? param?.name : undefined,
      )
    }

    return result
  }

  protected override checkDecoratorUses(info: ComponentInfo): void {
    super.checkDecoratorUses(info)
    if (!this.locations) return

    for (const { name } of info.node.decorators) this.useDecorator(name)
    for (const name of writtenNeeds(info.node)) this.useDecorator(name)
  }

  protected override resolveDecoratorParams(info: DecoratorInfo): void {
    super.resolveDecoratorParams(info)
    if (!this.locations) return

    this.select(info.node.name, () => decoratorType(info), info.node.name, 'decorator')
    for (const name of writtenNeeds(info.node)) this.useDecorator(name)
    for (const { name } of info.node.includes) this.useDecorator(name)
  }

  protected override checkDecoratorMember(node: ast.DecoratorMember): Type {
    const type = super.checkDecoratorMember(node)

    if (this.locations) {
      this.useDecorator(node.decorator)

      const decorator = this.decorators.get(node.decorator.name)?.node
      const declaration =
        decorator && describe(type) ? publicMemberName(decorator, node.member.name) : undefined

      this.select(node.member, () => type, declaration)
    }

    return type
  }

  private useDecorator(name: ast.Identifier): void {
    if (!this.at(name)) return

    const info = this.decorators.get(name.name)

    if (!info) return

    const declaration = this.importedDecorators.has(info)
      ? this.locations?.decoratorImports.get(name.name)
      : info.node.name

    this.select(name, () => decoratorType(info), declaration, 'decorator')
  }

  protected override declareImport(node: ast.ImportDeclaration): void {
    super.declareImport(node)
    if (!this.locations) return

    for (const { imported, local } of node.namedImports) {
      const info = this.decorators.get(imported.name)

      if (info && this.importedDecorators.has(info)) {
        this.locations.decoratorImports.set(imported.name, local)
        this.select(local, () => decoratorType(info), local, 'decorator')
      }
    }
  }

  private at(node: ast.NodeBase): boolean {
    if (this.options.navigationAll) return node.start < node.end

    const offset = this.options.navigationAt

    return (
      offset !== undefined && node.start < node.end && node.start <= offset && offset <= node.end
    )
  }

  private select(
    name: ast.Identifier,
    detail: Selection['detail'],
    declaration?: ast.Identifier,
    space?: SymbolAt['space'],
  ): void {
    if (!this.at(name) || !this.locations?.original.has(name)) return

    if (this.options.navigationAll) {
      if (declaration && this.locations.original.has(declaration)) {
        const before = this.referenceIndex.get(name.start)

        if (!before || before.declaration === before.name) {
          this.referenceIndex.set(name.start, { name, declaration, space })
        }
      }

      if (
        this.options.navigationAt === undefined ||
        name.start > this.options.navigationAt ||
        name.end < this.options.navigationAt
      )
        return
    }

    // Keep definitions of declarations themselves the same as before.
    if (declaration === name) declaration = undefined

    const before = this.selection

    // Keep the first symbol at an offset unless the same name later acquires a definition.
    if (
      before &&
      (before.name !== name
        ? name.end - name.start >= before.name.end - before.name.start
        : !declaration || before.declaration)
    )
      return

    this.selection = {
      name,
      detail,
      declaration:
        declaration && this.locations.original.has(declaration) ? declaration : undefined,
      space,
    }
  }
}
