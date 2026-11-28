import type * as ast from './ast.ts';
import type { CheckOptions } from './checker/context.ts';
import { declaredIn } from './names.ts';
import { forEachChild } from './walk.ts';

type Owner = ast.ComponentDeclaration | ast.DecoratorDeclaration;
type Names = Map<string, ast.Identifier>;

const written = new WeakMap<Owner, readonly ast.Identifier[]>();
const forwarded = new WeakSet<ast.Identifier>();

/** Only written names are declarations. A forwarded dependency may be defined in another module. */
export function writtenNeeds(owner: Owner): readonly ast.Identifier[] {
  return written.get(owner) ?? owner.needs ?? [];
}

export function isForwardedNeed(name: ast.Identifier): boolean {
  return forwarded.has(name);
}

export function decoratorReferences(node: ast.Node): ast.Identifier[] {
  const found: ast.Identifier[] = [];
  const visit = (part: ast.Node): void => {
    if (part.kind === 'DecoratorMember') found.push(part.decorator);
    else forEachChild(part, visit);
  };

  visit(node);

  return found;
}

interface Plan {
  owner: Owner;
  explicit: readonly ast.Identifier[];
  needed: Names;
  provided: Set<string>;
  uses: { target: Owner; at: ast.Identifier }[];
}

/** Computes context requirements before the checker and emitter expand decorators and components. */
export function inferContext(
  program: ast.Program,
  importModule: CheckOptions['importModule'],
): void {
  const owners = program.body.filter(
    (node) => node.kind === 'ComponentDeclaration' || node.kind === 'DecoratorDeclaration',
  );

  if (owners.length === 0) return;

  const components = new Map<string, ast.ComponentDeclaration>();
  const decorators = new Map<string, ast.DecoratorDeclaration>();

  for (const node of program.body) {
    if (node.kind !== 'ImportDeclaration' || !node.source.value.endsWith('.rk')) continue;

    const found = importModule?.(node.source.value);

    if (!found || !('exports' in found)) continue;
    for (const { imported, local } of node.namedImports) {
      const component = found.exports.components?.get(imported.name);
      const decorator = found.exports.decorators?.get(imported.name);

      if (component) components.set(local.name, component.node);
      if (decorator) decorators.set(local.name, decorator.node);
    }
  }

  for (const owner of owners) {
    if (owner.kind === 'ComponentDeclaration') components.set(owner.name.name, owner);
    else decorators.set(owner.name.name, owner);
  }

  const plans = new Map(owners.map((owner) => [owner, plan(owner, components, decorators)]));
  let changed = true;

  // Recursive components and forward declarations have the same requirements in every order.
  while (changed) {
    changed = false;
    for (const { needed, provided, uses } of plans.values()) {
      for (const { target, at } of uses) {
        const requirements = plans.get(target)?.needed.values() ?? target.needs ?? [];

        for (const { name } of requirements) {
          if (needed.has(name) || provided.has(name)) continue;

          const requirement = { ...at, name };

          forwarded.add(requirement);
          needed.set(name, requirement);
          changed = true;
        }
      }
    }
  }

  for (const { owner, explicit, needed } of plans.values()) {
    const inferred = [...needed.values()].filter(
      (name) => !explicit.some((each) => each.name === name.name),
    );

    if (owner.kind === 'DecoratorDeclaration' || explicit.length > 0 || inferred.length > 0) {
      owner.needs = [...explicit, ...inferred];
    }
  }
}

function plan(
  owner: Owner,
  components: ReadonlyMap<string, ast.ComponentDeclaration>,
  decorators: ReadonlyMap<string, ast.DecoratorDeclaration>,
): Plan {
  const explicit = writtenNeeds(owner);

  written.set(owner, explicit);

  const needed = new Map(explicit.map((name) => [name.name, name]));
  const provided = new Set<string>();
  const uses: Plan['uses'] = [];
  const applications = owner.kind === 'ComponentDeclaration' ? owner.decorators : owner.includes;
  const apply = (at: ast.Identifier): void => {
    if (provided.has(at.name)) return;
    provided.add(at.name);

    const decorator = decorators.get(at.name);

    if (!decorator) return;
    uses.push({ target: decorator, at });
    for (const included of decorator.includes) apply(included.name);
  };

  for (const use of applications) apply(use.name);
  if (owner.kind === 'DecoratorDeclaration') provided.add(owner.name.name);

  const visit = (node: ast.Node, hidden: ReadonlySet<string>): void => {
    if (node.kind === 'DecoratorMember') {
      const name = node.decorator;

      if (!provided.has(name.name) && !needed.has(name.name)) needed.set(name.name, name);

      return;
    }

    if (
      node.kind === 'ElementExpression' &&
      node.tag &&
      node.value === null &&
      !hidden.has(node.tag.name)
    ) {
      const child = components.get(node.tag.name);

      if (child) uses.push({ target: child, at: node.tag });
    }

    const locals = scopeNames(node);
    const scope = locals.length === 0 ? hidden : new Set([...hidden, ...locals]);

    forEachChild(node, (child) =>
      visit(child, node.kind === 'ForInStatement' && child === node.iterable ? hidden : scope),
    );
  };

  const params = new Set(owner.params.map(({ name }) => name.name));

  forEachChild(owner, (node) => visit(node, params));

  return { owner, explicit, needed, provided, uses };
}

/** Distinguish named component tags from values that hide the module's component. */
function scopeNames(node: ast.Node): string[] {
  switch (node.kind) {
    case 'BlockStatement':
    case 'SwitchCase':
      return declaredIn(node.body);

    case 'FuncDeclaration':
    case 'FuncExpression':
    case 'ArrowFunction':
    case 'MethodDeclaration':
    case 'ConstructorDeclaration':
      return node.params.map(({ name }) => name.name);

    case 'ForInStatement':
      return node.key ? [node.key.name, node.value.name] : [node.value.name];

    case 'ForStatement':
      return node.init ? declaredIn([node.init]) : [];

    case 'CatchClause':
      return node.param ? [node.param.name] : [];

    default:
      return [];
  }
}
