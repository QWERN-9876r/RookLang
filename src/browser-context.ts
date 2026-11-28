import type * as ast from './ast.ts';
import { decoratedName, publicMembers } from './decorator-names.ts';
import type { DecoratorSource } from './decorators.ts';
import { appliedDecorators } from './server-context.ts';
import { forEachChild } from './walk.ts';

export interface BrowserProvider {
  name: string;
  fields: Record<string, string>;
}

export function browserProviders(
  component: ast.ComponentDeclaration,
  sources: ReadonlyMap<string, DecoratorSource>,
  prefixes?: ReadonlyMap<string, string>,
): BrowserProvider[] {
  const declarations = new Map([...sources].map(([name, { node }]) => [name, node]));

  return appliedDecorators(component, declarations).map((decorator) => {
    const name = prefixes?.get(decorator.name.name) ?? decorator.name.name;
    const fields = Object.fromEntries(
      [...publicMembers(decorator, sources).keys()].map((member) => [
        member,
        decoratedName(name, member),
      ]),
    );

    return { name, fields };
  });
}

export function hasComponentUses(body: ast.BlockStatement): boolean {
  let found = false;
  const visit = (node: ast.Node): void => {
    if (found) return;
    if (node.kind === 'ElementExpression' && (node.value || /^[A-Z]/.test(node.tag?.name ?? ''))) {
      found = true;
    } else forEachChild(node, visit);
  };

  visit(body);

  return found;
}

/** Unknown component values can require context; a known subtree needs it only if it uses needs. */
export function usesBrowserContext(
  component: ast.ComponentDeclaration,
  lookup: (name: string) => ast.ComponentDeclaration | undefined,
): boolean {
  const seen = new Set<ast.ComponentDeclaration>();
  const uses = (candidate: ast.ComponentDeclaration): boolean => {
    if (candidate.needs?.length) return true;
    if (seen.has(candidate)) return false;
    seen.add(candidate);

    let found = false;
    const visit = (node: ast.Node): void => {
      if (found) return;
      if (node.kind === 'ElementExpression') {
        if (node.value) {
          found = true;

          return;
        }

        const tag = node.tag?.name ?? '';

        if (/^[A-Z]/.test(tag)) {
          const child = lookup(tag);

          if (!child || uses(child)) {
            found = true;

            return;
          }
        }
      }

      forEachChild(node, visit);
    };

    visit(candidate.body);

    return found;
  };

  return uses(component);
}
