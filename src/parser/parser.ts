import type * as ast from '../ast.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { lowerHooks } from '../hooks.ts';
import { tokenize } from '../lexer/lexer.ts';
import type { SourceComment, Token } from '../lexer/token.ts';
import { MarkupParser } from './markup.ts';

export interface ParseResult {
  program: ast.Program;
  tokens: Token[];
  comments: SourceComment[];
  /** Lexer and parser errors, sorted by position. */
  diagnostics: Diagnostic[];
  warnings: Diagnostic[];
}

// The parser of a module; its layers are listed in base.ts.

class Parser extends MarkupParser {
  parseProgram(): ast.Program {
    const body = this.parseStatements(() => false);

    return { kind: 'Program', body, start: 0, end: this.peek().end };
  }
}

/**
 * Parses a module. Markup and components are read unless `markup` is false: the entries of the
 * compiler (src/config.ts) turn them off unless the package turns them on. With `"html"` they are
 * those of the server, whose components may wait (docs/server.md).
 */
export function parse(
  text: string,
  options: { markup?: boolean | 'html'; preserveHooks?: boolean } = {},
): ParseResult {
  const { tokens, comments, diagnostics } = tokenize(text);
  const parser = new Parser(text, tokens, options.markup ?? true);
  const raw = parser.parseProgram();
  const errors = [...diagnostics, ...parser.diagnostics];
  const program =
    options.preserveHooks || errors.length > 0
      ? raw
      : lowerHooks(raw, errors, options.markup === 'html');

  return {
    program,
    tokens,
    comments,
    diagnostics: errors.sort((a, b) => a.start - b.start),
    warnings: parser.warnings.sort((a, b) => a.start - b.start),
  };
}
