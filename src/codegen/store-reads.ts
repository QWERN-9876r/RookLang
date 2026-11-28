import type * as ast from '../ast.ts';
import { nonNull, type Type } from '../checker/types.ts';
import { forEachChild } from '../walk.ts';

export type ObservedRead = (node: ast.Node) => boolean;

/** Store reads are known from their types; an ordinary property access stays a JS property access. */
export function storeRead(
  node: ast.Node,
  typeOf: (node: ast.Expression) => Type | undefined,
): boolean {
  if (node.kind !== 'MemberExpression' && node.kind !== 'IndexExpression') return false;

  const type = typeOf(node.object);

  if (!type) return false;

  const receiver = nonNull(type);

  return (
    receiver.kind === 'object' &&
    receiver.store !== undefined &&
    (node.kind !== 'MemberExpression' || receiver.members.get(node.property.name)?.method !== true)
  );
}

export function readsObserved(node: ast.Node, reads: ObservedRead, skipHandlers = true): boolean {
  if (
    skipHandlers &&
    (node.kind === 'EventHandler' ||
      node.kind === 'MountStatement' ||
      node.kind === 'EffectStatement')
  )
    return false;
  if (skipHandlers && node.kind === 'JsxAttribute' && /^on[A-Z]/.test(node.name.name)) return false;
  if (reads(node)) return true;

  let found = false;

  forEachChild(node, (child) => {
    found ||= readsObserved(child, reads, skipHandlers);
  });

  return found;
}
