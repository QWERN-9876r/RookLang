import type { SourceFile } from './source.ts';

/** A change of the text of a module: what is between the offsets becomes `text`. */
export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface DiagnosticDetails {
  code?: string;
  tags?: ('unnecessary' | 'deprecated')[];
  /** Other locations in the same source file that explain the problem. */
  related?: { message: string; start: number; end: number }[];
  /** A compiler-provided edit that the editor can offer as a quick fix. */
  fix?: { title: string; edit: TextEdit };
}

export interface Diagnostic extends DiagnosticDetails {
  message: string;
  /** Offsets into the source text. */
  start: number;
  end: number;
}

/**
 * Formats a diagnostic in the usual compiler style:
 *
 *     hello.rk:2:9: error: unterminated string literal
 *     2 | let s = "abc
 *       |         ^^^^
 *
 * Warnings do not stop compilation: `warning:` instead of `error:`.
 */
export function formatDiagnostic(
  file: SourceFile,
  diagnostic: Diagnostic,
  severity: 'error' | 'warning' = 'error',
  style: (format: 'path' | 'bold' | 'dim' | 'red' | 'yellow', text: string) => string = (_, text) =>
    text,
  renderLine: (text: string, start: number) => string = (text) => text,
): string {
  const { line, column } = file.position(diagnostic.start);
  const text = file.lineText(line);
  // Keep tabs so that the caret lines up with the source line.
  const indent = text.slice(0, column - 1).replace(/[^\t]/g, ' ');
  const width = Math.max(1, Math.min(diagnostic.end - diagnostic.start, text.length - column + 1));
  const gutter = ' '.repeat(String(line).length);
  const color = severity === 'error' ? 'red' : 'yellow';
  const location = style('path', file.name) + style('bold', `:${line}:${column}:`);
  const label = style(color, `${severity}:`);

  return [
    `${location} ${label} ${diagnostic.message}`,
    `${style('dim', `${line} |`)} ${renderLine(text, diagnostic.start - column + 1)}`,
    `${style('dim', `${gutter} |`)} ${indent}${style(color, '^'.repeat(width))}`,
  ].join('\n');
}
