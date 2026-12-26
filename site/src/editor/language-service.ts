import * as monaco from 'monaco-editor/editor/editor.api'
import { complete, compile, type Completion } from '../../../src/browser.ts'
import { markupOf } from '../server-programs.ts'

const KINDS: Record<Completion['kind'], monaco.languages.CompletionItemKind> = {
  variable: monaco.languages.CompletionItemKind.Variable,
  constant: monaco.languages.CompletionItemKind.Constant,
  function: monaco.languages.CompletionItemKind.Function,
  class: monaco.languages.CompletionItemKind.Class,
  component: monaco.languages.CompletionItemKind.Class,
  type: monaco.languages.CompletionItemKind.Interface,
  property: monaco.languages.CompletionItemKind.Property,
  method: monaco.languages.CompletionItemKind.Method,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  tag: monaco.languages.CompletionItemKind.Property,
  attribute: monaco.languages.CompletionItemKind.Value,
  literal: monaco.languages.CompletionItemKind.Value,
}

export function registerCompletion(language: string): void {
  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: ['.', '<'],
    provideCompletionItems(model, position) {
      const source = model.getValue()
      const list = complete(source, model.getOffsetAt(position), {
        markup: markupOf(source),
      })
      const start = model.getPositionAt(list.start)
      const end = model.getPositionAt(list.replaceEnd ?? list.end)
      const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column)

      // The compiler lists the nearest names first; the order stays among equal matches.
      return {
        suggestions: list.items.map((item, index) => ({
          label: item.name,
          kind: KINDS[item.kind],
          ...(item.detail === undefined ? {} : { detail: item.detail }),
          sortText: String(index).padStart(5, '0'),
          insertText: item.insertText ?? item.name,
          range,
        })),
      }
    },
  })
}

/** The errors and warnings of the compiler, under the code they are about. */
export function check(model: monaco.editor.ITextModel): void {
  const source = model.getValue()
  const result = compile(source, null, { markup: markupOf(source) })
  const marker =
    (severity: monaco.MarkerSeverity) =>
    (diagnostic: (typeof result.diagnostics)[number]): monaco.editor.IMarkerData => ({
      message: diagnostic.message,
      severity,
      startLineNumber: diagnostic.line,
      startColumn: diagnostic.column,
      endLineNumber: diagnostic.endLine,
      // An empty range would show nothing.
      endColumn:
        diagnostic.endLine === diagnostic.line && diagnostic.endColumn <= diagnostic.column
          ? diagnostic.column + 1
          : diagnostic.endColumn,
    })

  monaco.editor.setModelMarkers(model, model.getLanguageId(), [
    ...result.diagnostics.map(marker(monaco.MarkerSeverity.Error)),
    ...result.warnings.map(marker(monaco.MarkerSeverity.Warning)),
  ])
}
