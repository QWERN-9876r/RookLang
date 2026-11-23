import type * as ast from '../ast.ts';
import { CompletionChecker } from './completion.ts';
import { eventCompletions } from './event-listeners.ts';
import type { Type } from './types.ts';

/** Event names in the first argument of a listener call, before ordinary name completion. */
export abstract class LiteralCompletionChecker extends CompletionChecker {
  protected override checkCall(
    node: ast.CallExpression,
    callee: Type,
    expected: Type | null = null,
  ): Type {
    const [event] = node.arguments;
    const cursor = this.options.completion;
    const quoted = event?.kind === 'StringLiteral';
    const name = quoted ? event.value : event?.kind === 'Identifier' ? event.name : undefined;

    if (cursor !== undefined && name === cursor) {
      const items = eventCompletions(callee, quoted);

      if (items.length > 0) this.complete('literal', () => items);
    }

    return super.checkCall(node, callee, expected);
  }
}
