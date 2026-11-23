import type * as ast from '../ast.ts';
import type { Completion } from './context.ts';
import { callSignature, signaturesOf } from './helpers.ts';
import {
  literal,
  typeToString,
  union,
  unionMembers,
  type FunctionType,
  type LiteralType,
  type Type,
} from './types.ts';

/** Keeps the literal-event signature for a known key and the string overload for custom events. */
export function listenerOverloads(
  signature: FunctionType,
  args: ast.CallExpression['arguments'],
  identifierType: (node: ast.Identifier) => Type,
): FunctionType[] {
  const overloads = signaturesOf(signature);
  const named = overloads.filter((each) => each.eventTypes);

  if (named.length === 0) return overloads;

  const fallback = overloads.filter((each) => !each.eventTypes);
  const [eventName, listener] = args;
  const key =
    eventName?.kind === 'StringLiteral'
      ? literal(eventName.value)
      : eventName?.kind === 'Identifier'
        ? identifierType(eventName)
        : undefined;
  const names = key ? unionMembers(key) : [];
  const matched =
    names.length > 0 &&
    names.every(
      (each): each is LiteralType => each.kind === 'literal' && typeof each.value === 'string',
    )
      ? named.flatMap((each) =>
          specializeListener(
            each,
            names.map((name) => String(name.value)),
          ),
        )
      : [];

  if (matched.length === 0) return fallback.length > 0 ? fallback : overloads;
  // An inline listener gets its contextual type from the event. The string overload also
  // accepts listener objects, so keep it available for listeners supplied as values.
  if (listener?.kind === 'ArrowFunction' || listener?.kind === 'FuncExpression') return matched;

  return [...matched, ...fallback];
}

function specializeListener(signature: FunctionType, names: string[]): FunctionType[] {
  const events = names.map((name) => signature.eventTypes?.get(name));
  const callback = signature.params[1];

  if (!events.every((event) => event !== undefined) || callback?.kind !== 'function') return [];

  return [
    {
      ...signature,
      typeParams: [],
      params: [
        union(names.map(literal)),
        // The DOM ignores the return value, including in an expression-bodied listener.
        { ...callback, params: [union(events), ...callback.params.slice(1)], results: [] },
        ...signature.params.slice(2),
      ],
    },
  ];
}

export function eventCompletions(callee: Type, quoted: boolean): Completion[] {
  const signature = callSignature(callee);

  if (!signature) return [];

  const events = new Map<string, Type>();

  for (const each of signaturesOf(signature)) {
    for (const [name, type] of each.eventTypes ?? []) events.set(name, type);
  }

  return [...events].map(([name, type]) => ({
    name,
    kind: 'literal',
    detail: typeToString(type),
    ...(quoted ? {} : { insertText: JSON.stringify(name) }),
  }));
}
