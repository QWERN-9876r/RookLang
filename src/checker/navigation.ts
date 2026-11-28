import { writtenNeeds } from '../context-needs.ts';
import type * as ast from '../ast.ts';
import { LiteralCompletionChecker } from './literal-completion.ts';
import { NavigationLocations } from './navigation-locations.ts';
import { callSignature } from './helpers.ts';
import type {
  AliasEntry,
  Binding,
  BindingKind,
  CheckOptions,
  ComponentInfo,
  DecoratorInfo,
} from './context.ts';
import {
  typeToString,
  type ClassInfo,
  type FunctionType,
  type Member,
  type ObjectType,
  type Type,
  type TypeParam,
} from './types.ts';
export interface SymbolAt {
  name: ast.Identifier;
  detail?: string;
  declaration?: ast.Identifier;
  declarationNode?: ast.Statement;
  signature?: FunctionType;
  space?: 'value' | 'type' | 'decorator';
}

interface Selection {
  name: ast.Identifier;
  detail?: () => Type | string | null | undefined;
  declaration?: ast.Identifier;
  space?: SymbolAt['space'];
}

/** Takes declaration locations from the same bindings and scopes that the checker uses. */
export abstract class NavigationChecker extends LiteralCompletionChecker {
  private readonly locations: NavigationLocations | undefined;
  private selection: Selection | undefined;

  constructor(program: ast.Program, options: CheckOptions) {
    super(program, options);
    if (options.navigationAt !== undefined) this.locations = new NavigationLocations(program);
  }

  protected symbolAt(): SymbolAt | undefined {
    const selected = this.selection;

    if (!selected) return undefined;

    const { name, declaration, space } = selected;
    const value = selected.detail?.();
    const detail = typeof value === 'string' ? value : describe(value);
    const signature = value && typeof value !== 'string' ? callSignature(value) : null;
    const declarationNode = this.locations?.declarations.get(declaration ?? name);

    return {
      name,
      ...(detail !== undefined && { detail }),
      ...(declaration && { declaration }),
      ...(declarationNode && { declarationNode }),
      ...(signature && { signature }),
      ...(space && { space }),
    };
  }

  protected override declareValue(
    id: ast.Identifier,
    kind: BindingKind,
    type: Type | null,
  ): Binding {
    const binding = super.declareValue(id, kind, type);

    if (this.locations && id.name !== '_') {
      this.locations.values.set(binding, id);
      this.select(id, () => this.bindingType(binding));
    }

    return binding;
  }

  protected override checkIdentifier(node: ast.Identifier): Type {
    const type = super.checkIdentifier(node);

    this.useValue(node, type);

    return type;
  }

  protected override checkTarget(node: ast.Expression): Type {
    const type = super.checkTarget(node);

    if (node.kind === 'Identifier') this.useValue(node, type);

    return type;
  }

  private useValue(name: ast.Identifier, type: Type): void {
    if (!this.at(name) || !this.locations) return;

    const binding = this.lookupValue(name.name);

    if (!binding) return;
    this.select(
      name,
      () => (type.kind === 'unknown' ? this.bindingType(binding) : type),
      this.locations.values.get(binding),
      'value',
    );
  }

  private bindingType(binding: Binding): Type | null {
    return binding.component ? this.componentValue(binding.component) : binding.type;
  }

  protected override checkRefAttribute(
    attribute: ast.JsxAttribute,
    node: ast.ElementExpression,
  ): void {
    super.checkRefAttribute(attribute, node);

    const { value } = attribute;

    if (value?.kind !== 'Identifier' || !this.at(value)) return;

    const type = this.checkedTypes.get(value);

    if (type) this.useValue(value, type);
  }

  protected override declareType(id: ast.Identifier, entry: Type | AliasEntry): void {
    super.declareType(id, entry);
    if (!this.locations) return;

    this.locations.typeScope(this.scope).set(id.name, id);
    this.select(id, () => describe(entry.kind === 'alias' ? entry.resolved : entry));
  }

  protected override resolveTypeName(
    name: ast.Identifier,
    args: readonly ast.TypeNode[] = [],
  ): Type {
    const type = super.resolveTypeName(name, args);

    if (this.locations && this.at(name)) {
      this.select(
        name,
        () => describe(type),
        this.locations.typeName(this.scope, name.name),
        'type',
      );
    }

    return type;
  }

  protected override createTypeParams(nodes: readonly ast.TypeParameter[]): TypeParam[] {
    const params = super.createTypeParams(nodes);
    const locations = this.locations;

    if (locations) {
      nodes.forEach(({ name }, i) => {
        const param = params[i]!;

        locations.typeParams.set(param, name);
        this.select(name, () =>
          param.constraint ? `${param.name} ${typeToString(param.constraint)}` : param.name,
        );
      });
    }

    return params;
  }

  protected override declareMember(
    info: ClassInfo,
    isStatic: boolean,
    name: ast.Identifier,
    member: Member,
  ): void {
    super.declareMember(info, isStatic, name, member);
    if (!this.locations) return;

    this.locations.classMembers(info, isStatic).set(name.name, name);
    this.select(name, () =>
      describe((isStatic ? info.statics : info.members).get(name.name)?.type),
    );
  }

  protected override fillMembers(object: ObjectType, members: readonly ast.TypeMember[]): void {
    super.fillMembers(object, members);
    if (!this.locations) return;

    for (const member of members) {
      if (member.kind === 'IndexSignature') continue;

      const found = object.members.get(member.name.name);

      if (!found) continue;
      this.locations.members.set(found, member.name);
      this.select(member.name, () => describe(found.type));
    }
  }

  protected override findMember(
    object: Type,
    name: string,
    node: ast.NodeBase,
  ): Member | 'any' | undefined {
    const member = super.findMember(object, name, node);

    if (
      this.locations &&
      this.at(node) &&
      member &&
      member !== 'any' &&
      'kind' in node &&
      node.kind === 'Identifier'
    ) {
      const id = node as ast.Identifier;
      const declaration = member.owner
        ? this.locations.classMembers(member.owner, object.kind === 'classValue').get(name)
        : this.locations.members.get(member);

      this.select(id, () => member.type, declaration);
    }

    return member;
  }

  protected override checkComponentUse(node: ast.ElementExpression, tag: ast.Identifier): Type {
    const result = super.checkComponentUse(node, tag);
    const locations = this.locations;

    if (!locations || !this.at(node)) return result;

    const binding = this.lookupValue(tag.name);
    const info = binding?.component;

    if (!binding || !info) return result;

    const declaration = locations.values.get(binding);

    this.select(tag, () => this.bindingType(binding), declaration, 'value');
    for (const attribute of node.attributes) {
      if (attribute.kind !== 'JsxAttribute' || !this.at(attribute.name)) continue;

      const propName = attribute.name.name.replace(/^bind:/, '');
      const param = info.node.params.find((each) => each.name.name === propName);
      const type = info.props.get(propName)?.type;

      this.select(
        attribute.name,
        () => describe(type),
        declaration === info.node.name ? param?.name : undefined,
      );
    }

    return result;
  }

  protected override checkDecoratorUses(info: ComponentInfo): void {
    super.checkDecoratorUses(info);
    if (!this.locations) return;

    for (const { name } of info.node.decorators) this.useDecorator(name);
    for (const name of writtenNeeds(info.node)) this.useDecorator(name);
  }

  protected override resolveDecoratorParams(info: DecoratorInfo): void {
    super.resolveDecoratorParams(info);
    if (!this.locations) return;

    this.select(info.node.name, () => decoratorType(info));
    for (const name of writtenNeeds(info.node)) this.useDecorator(name);
    for (const { name } of info.node.includes) this.useDecorator(name);
  }

  protected override checkDecoratorMember(node: ast.DecoratorMember): Type {
    const type = super.checkDecoratorMember(node);

    if (this.locations) {
      this.useDecorator(node.decorator);

      const decorator = this.decorators.get(node.decorator.name)?.node;
      const declaration =
        decorator && describe(type) ? publicMemberName(decorator, node.member.name) : undefined;

      this.select(node.member, () => type, declaration);
    }

    return type;
  }

  private useDecorator(name: ast.Identifier): void {
    if (!this.at(name)) return;

    const info = this.decorators.get(name.name);

    if (!info) return;

    const declaration = this.importedDecorators.has(info)
      ? this.locations?.decoratorImports.get(name.name)
      : info.node.name;

    this.select(name, () => decoratorType(info), declaration, 'decorator');
  }

  protected override declareImport(node: ast.ImportDeclaration): void {
    super.declareImport(node);
    if (!this.locations) return;

    for (const { imported, local } of node.namedImports) {
      const info = this.decorators.get(imported.name);

      if (info && this.importedDecorators.has(info)) {
        this.locations.decoratorImports.set(imported.name, local);
        this.select(local, () => decoratorType(info));
      }
    }
  }

  private at(node: ast.NodeBase): boolean {
    const offset = this.options.navigationAt;

    return (
      offset !== undefined && node.start < node.end && node.start <= offset && offset <= node.end
    );
  }

  private select(
    name: ast.Identifier,
    detail: Selection['detail'],
    declaration?: ast.Identifier,
    space?: SymbolAt['space'],
  ): void {
    if (!this.at(name) || !this.locations?.original.has(name)) return;

    const before = this.selection;

    // Keep the first symbol at an offset unless the same name later acquires a definition.
    if (
      before &&
      (before.name !== name
        ? name.end - name.start >= before.name.end - before.name.start
        : !declaration || before.declaration)
    )
      return;

    this.selection = {
      name,
      detail,
      declaration:
        declaration && this.locations.original.has(declaration) ? declaration : undefined,
      space,
    };
  }
}

function describe(type: Type | null | undefined): string | undefined {
  return type && type.kind !== 'unknown' ? typeToString(type) : undefined;
}

function decoratorType(info: DecoratorInfo): string {
  const params = info.node.params.map(
    ({ name }, i) => `${name.name} ${typeToString(info.params[i] ?? { kind: 'unknown' })}`,
  );

  return `dec ${info.node.name.name}(${params.join(', ')})`;
}

function publicMemberName(
  decorator: ast.DecoratorDeclaration,
  name: string,
): ast.Identifier | undefined {
  const param = decorator.params.find((each) => each.property && each.name.name === name);

  if (param) return param.name;

  for (const statement of decorator.body.body) {
    if (
      statement.kind === 'FuncDeclaration' &&
      statement.isPublic &&
      statement.name.name === name
    ) {
      return statement.name;
    }

    if (statement.kind === 'VariableDeclaration' && statement.isPublic) {
      const member = statement.names.find((each) => each.name === name);

      if (member) return member;
    }
  }

  return undefined;
}
