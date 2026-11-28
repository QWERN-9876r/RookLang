import { describe, expect, it } from 'vitest';
import {
  CodeActionKind,
  CompletionItemKind,
  DiagnosticSeverity,
  DiagnosticTag,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { toDefinition, toHover } from '../editors/vscode/src/navigation.mts';
import {
  diagnosticActions,
  toCompletionItems,
  toDiagnostics,
  toQuickFixes,
} from '../editors/vscode/src/convert.mts';
import { compile, complete, navigate } from '../src/index.ts';

// The language server of the VS Code extension: what it sends for the results of the compiler.

function document(text: string): TextDocument {
  return TextDocument.create('file:///app.rk', 'rooklang', 1, text);
}

describe('language server', () => {
  it('replaces the event name without duplicating the quotes', () => {
    const text = 'window.removeEventListener("keyup", handler)';
    const start = text.indexOf('keyup');
    const doc = document(text);
    const keydown = toCompletionItems(doc, complete(text, start + 2)).find(
      (item) => item.label === 'keydown',
    );

    expect(keydown?.textEdit).toEqual({
      range: { start: { line: 0, character: start }, end: { line: 0, character: start + 5 } },
      newText: 'keydown',
    });
  });

  it('uses VS Code coordinates and the Rook language ID for hover and definition', () => {
    const text = 'const answer = 42\nconsole.log(answer)';
    const doc = document(text);
    const result = navigate(text, text.lastIndexOf('answer'));

    expect(toHover(doc, result)).toEqual({
      contents: { language: 'rook', value: 'answer number' },
      range: { start: { line: 1, character: 12 }, end: { line: 1, character: 18 } },
    });
    expect(toDefinition(doc.uri, result?.definition)).toEqual({
      uri: doc.uri,
      range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } },
    });
  });

  it('sends errors and warnings with their lines and columns', () => {
    const text = 'let a = 1\nlet b string = a\n';
    const [error] = toDiagnostics(document(text), compile(text));

    expect(error).toEqual({
      message: 'cannot use number as string',
      severity: DiagnosticSeverity.Error,
      source: 'rook',
      range: { start: { line: 1, character: 15 }, end: { line: 1, character: 16 } },
    });

    const warnings = toDiagnostics(document(text), {
      code: '',
      diagnostics: [],
      warnings: [{ message: 'unused', start: 0, end: 3 }],
      dependencies: [],
    });

    expect(warnings[0]?.severity).toBe(DiagnosticSeverity.Warning);
  });

  it('sends completion items that replace the name being typed, in the order of the compiler', () => {
    const text = 'let total = 1\nconsole.log(to)';
    const [item] = toCompletionItems(document(text), complete(text, text.length - 1));

    expect(item).toEqual({
      label: 'total',
      kind: CompletionItemKind.Variable,
      detail: 'number',
      sortText: '00000',
      textEdit: {
        range: { start: { line: 1, character: 12 }, end: { line: 1, character: 14 } },
        newText: 'total',
      },
    });
  });

  it('replaces the entire identifier even when the cursor is in its middle', () => {
    const text = 'let total = 1\nconsole.log(tofal)';
    const doc = document(text);
    const [item] = toCompletionItems(doc, complete(text, text.indexOf('tofal') + 2));

    expect(item?.textEdit).toEqual({
      range: { start: { line: 1, character: 12 }, end: { line: 1, character: 17 } },
      newText: 'total',
    });
  });

  it('sends the import of a name of another module with its item', () => {
    const text = 'import { a } from "./a.rk"\nfo';
    const [item] = toCompletionItems(document(text), {
      start: 27,
      end: 29,
      items: [
        {
          name: 'format',
          kind: 'function',
          import: { specifier: './lib.rk', edit: { start: 18, end: 26, text: ', format' } },
        },
      ],
    });

    expect(item).toMatchObject({
      label: 'format',
      labelDetails: { description: './lib.rk' },
      detail: 'import from "./lib.rk"',
      additionalTextEdits: [
        {
          range: { start: { line: 0, character: 18 }, end: { line: 0, character: 26 } },
          newText: ', format',
        },
      ],
    });
  });

  it('sends quick fixes that import a name, preferred when there is one', () => {
    const text = 'format()';
    const [diagnostic] = toDiagnostics(document(text), compile(text));
    const fix = {
      title: 'Add import { format } from "./lib.rk"',
      edit: { start: 0, end: 0, text: 'import' },
    };
    const [action] = toQuickFixes(document(text), diagnostic!, [fix]);

    expect(action).toEqual({
      title: fix.title,
      kind: CodeActionKind.QuickFix,
      diagnostics: [diagnostic],
      isPreferred: true,
      edit: {
        changes: {
          'file:///app.rk': [
            {
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
              newText: 'import',
            },
          ],
        },
      },
    });
    expect(toQuickFixes(document(text), diagnostic!, [fix, fix])[0]?.isPreferred).toBe(false);
  });

  it('combines the import with a completion that starts at the same position', () => {
    const [item] = toCompletionItems(document('fo'), {
      start: 0,
      end: 2,
      items: [
        {
          name: 'format',
          kind: 'function',
          import: {
            specifier: './lib.rk',
            edit: { start: 0, end: 0, text: 'import { format } from "./lib.rk"\n\n' },
          },
        },
      ],
    });

    expect(item?.additionalTextEdits).toBeUndefined();
    expect(item?.textEdit).toMatchObject({
      newText: 'import { format } from "./lib.rk"\n\nformat',
    });
  });

  it('links to the opening tag and fixes the closing tag in the same document version', () => {
    const text = 'const el = <p>hi</div>';
    const doc = document(text);
    const [diagnostic] = toDiagnostics(doc, compile(text, { markup: true }));

    expect(diagnostic).toMatchObject({
      code: 'mismatched-tag',
      relatedInformation: [
        {
          message: 'opening tag',
          location: {
            uri: doc.uri,
            range: { start: { line: 0, character: 11 }, end: { line: 0, character: 13 } },
          },
        },
      ],
    });

    const [action] = diagnosticActions(doc, diagnostic!);
    const fixed = TextDocument.applyEdits(doc, action?.edit?.changes?.[doc.uri] ?? []);

    expect(fixed).toBe('const el = <p>hi</p>');
    expect(compile(fixed, { markup: true }).diagnostics).toEqual([]);
    expect(
      diagnosticActions(TextDocument.create(doc.uri, 'rooklang', 2, text), diagnostic!),
    ).toEqual([]);
  });

  it('marks code left out of the build as unnecessary', () => {
    const text = 'func makeOne<T any>() T { return make(T) }';
    const [warning] = toDiagnostics(document(text), compile(text));

    expect(warning).toMatchObject({
      code: 'unused-generic-function',
      severity: DiagnosticSeverity.Warning,
      tags: [DiagnosticTag.Unnecessary],
    });
  });

  it('marks deprecation warnings and applies the replacement to the right document version', () => {
    const source = 'const value = oldName';
    const doc = document(source);
    const start = source.indexOf('oldName');
    const [warning] = toDiagnostics(doc, {
      code: '',
      diagnostics: [],
      dependencies: [],
      warnings: [
        {
          message: 'oldName is deprecated; use newName',
          code: 'deprecated-fixture',
          tags: ['deprecated'],
          start,
          end: source.length,
          fix: {
            title: 'Replace oldName with newName',
            edit: { start, end: source.length, text: 'newName' },
          },
        },
      ],
    });

    expect(warning).toMatchObject({
      code: 'deprecated-fixture',
      severity: DiagnosticSeverity.Warning,
      tags: [DiagnosticTag.Deprecated],
    });

    const [action] = diagnosticActions(doc, warning!);

    expect(action?.isPreferred).toBe(true);
    expect(TextDocument.applyEdits(doc, action?.edit?.changes?.[doc.uri] ?? [])).toBe(
      'const value = newName',
    );
    expect(
      diagnosticActions(TextDocument.create(doc.uri, doc.languageId, 2, source), warning!),
    ).toEqual([]);
  });
});
