import { pathToFileURL } from 'node:url';
import type { Hover, Location } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { EditorLocation, NavigationResult } from '../../../src/index.ts';

export function toHover(document: TextDocument, result: NavigationResult | null): Hover | null {
  if (!result?.detail) return null;

  return {
    contents: { language: 'rook', value: result.detail },
    range: { start: document.positionAt(result.start), end: document.positionAt(result.end) },
  };
}

export function toDefinition(uri: string, definition: EditorLocation | undefined): Location | null {
  if (!definition) return null;

  const { filename, start, end } = definition;

  return {
    uri: filename ? pathToFileURL(filename).href : uri,
    range: {
      start: { line: start.line - 1, character: start.column - 1 },
      end: { line: end.line - 1, character: end.column - 1 },
    },
  };
}
