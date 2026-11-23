import type * as ast from '../ast.ts';
import { Emitter } from './emitter.ts';

/** Gives comments a place in the final output, even when a statement is lowered into several. */
export abstract class CommentEmitter extends Emitter {
  protected abstract writeStatement(node: ast.Statement): void;

  protected statement(node: ast.Statement): void {
    this.commentAnchor(node, () => this.writeStatement(node));
  }

  protected commentAnchor(node: ast.Node, write: () => void): void {
    const first = this.lines.length;

    write();
    if (!this.foreign.has(node)) this.options.commentAnchors?.mark(node, this.lines, first);
  }
}
