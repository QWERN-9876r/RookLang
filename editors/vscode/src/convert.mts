import {
  CodeActionKind,
  CompletionItemKind,
  DiagnosticSeverity,
  DiagnosticTag,
  type CodeAction,
  type CompletionItem,
  type Diagnostic,
  type TextEdit,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type {
  CompileResult,
  Completion,
  CompletionList,
  ImportFix,
  TextEdit as CompilerTextEdit,
} from '../../../src/index.ts';

// What the compiler gives, as the language server protocol wants it: offsets become positions.

export function toDiagnostics(document: TextDocument, result: CompileResult): Diagnostic[] {
  const convert = (
    { message, start, end, code, tags, related, fix }: CompileResult['diagnostics'][number],
    severity: DiagnosticSeverity,
  ): Diagnostic => ({
    message,
    severity,
    source: 'rook',
    range: { start: document.positionAt(start), end: document.positionAt(end) },
    ...(code === undefined ? {} : { code }),
    ...(tags && {
      tags: tags.map((tag) =>
        tag === 'deprecated' ? DiagnosticTag.Deprecated : DiagnosticTag.Unnecessary,
      ),
    }),
    ...(related && {
      relatedInformation: related.map(({ message, start, end }) => ({
        message,
        location: {
          uri: document.uri,
          range: { start: document.positionAt(start), end: document.positionAt(end) },
        },
      })),
    }),
    ...(fix && { data: { version: document.version, fix } }),
  });

  return [
    ...result.diagnostics.map((each) => convert(each, DiagnosticSeverity.Error)),
    ...result.warnings.map((each) => convert(each, DiagnosticSeverity.Warning)),
  ];
}

const KINDS: Record<Completion['kind'], CompletionItemKind> = {
  variable: CompletionItemKind.Variable,
  constant: CompletionItemKind.Constant,
  function: CompletionItemKind.Function,
  class: CompletionItemKind.Class,
  component: CompletionItemKind.Class,
  type: CompletionItemKind.Interface,
  property: CompletionItemKind.Property,
  method: CompletionItemKind.Method,
  keyword: CompletionItemKind.Keyword,
  tag: CompletionItemKind.Property,
  attribute: CompletionItemKind.Value,
  literal: CompletionItemKind.Value,
};

export function toCompletionItems(document: TextDocument, list: CompletionList): CompletionItem[] {
  const range = {
    start: document.positionAt(list.start),
    end: document.positionAt(list.replaceEnd ?? list.end),
  };

  // The compiler lists the nearest names first; VS Code keeps that order among equal matches.
  return list.items.map((item, index) => {
    const { name, detail, import: imported } = item;
    const edit = imported?.edit;
    // At the first name of a file, the import and the completion would start at the same place.
    const prefix = edit?.start === list.start && edit.end === list.start ? edit.text : '';

    return {
      label: name,
      kind: KINDS[item.kind],
      ...(detail === undefined ? {} : { detail }),
      ...(imported && {
        labelDetails: { description: imported.specifier },
        detail: [detail, `import from "${imported.specifier}"`].filter(Boolean).join('\n'),
        ...(!prefix && { additionalTextEdits: [toTextEdit(document, imported.edit)] }),
      }),
      sortText: String(index).padStart(5, '0'),
      textEdit: { range, newText: prefix + (item.insertText ?? name) },
    };
  });
}

export function toTextEdit(document: TextDocument, edit: CompilerTextEdit): TextEdit {
  return {
    range: { start: document.positionAt(edit.start), end: document.positionAt(edit.end) },
    newText: edit.text,
  };
}

/** Turns compiler edits into quick fixes, preferred when there is only one choice. */
export function toQuickFixes(
  document: TextDocument,
  diagnostic: Diagnostic,
  fixes: readonly ImportFix[],
): CodeAction[] {
  return fixes.map((fix) => ({
    title: fix.title,
    kind: CodeActionKind.QuickFix,
    diagnostics: [diagnostic],
    // Only one module exports the name: VS Code may apply the fix by itself (Auto Fix).
    isPreferred: fixes.length === 1,
    edit: { changes: { [document.uri]: [toTextEdit(document, fix.edit)] } },
  }));
}

/** Applies a compiler-provided edit only to the document version it was computed for. */
export function diagnosticActions(document: TextDocument, diagnostic: Diagnostic): CodeAction[] {
  const data = diagnostic.data as { version?: number; fix?: ImportFix } | undefined;

  return data?.version === document.version && data.fix
    ? toQuickFixes(document, diagnostic, [data.fix])
    : [];
}
