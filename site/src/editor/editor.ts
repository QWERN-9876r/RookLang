import './features.ts'
import * as monaco from 'monaco-editor/editor/editor.api'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import type * as LanguageService from './language-service.ts'
import { applyPageTheme } from './theme.ts'

// The editor of the playground: the one of VS Code (Monaco), with the grammar of the VS Code
// extension, the errors of the compiler under the code and the completion of the language server.
// It is loaded with load.ts when the text area gets focus; until then, and on touch screens,
// playground.rk shows its own text area.

const LANGUAGE = 'rook'
/** Errors are checked once the typing stops for this long. */
const DELAY = 250

export interface EditorOptions {
  value: string
  /** The accessible name of the text area. */
  label: string
  onChange: (value: string) => void
  /** Ctrl+Enter or ⌘Enter: run the program. */
  onRun: () => void
}

export interface Editor {
  /** Replaces the code, e.g. with an example opened in the playground. */
  setValue: (value: string) => void
  focus: (start: number, end: number) => void
  dispose: () => void
}

let registered = false
let services: Promise<typeof LanguageService> | undefined
let highlighting: Promise<void> | undefined

/** Register the language before creating the model so typing and indentation work immediately. */
function setUp(): void {
  if (registered) return

  registered = true
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
  monaco.languages.register({ id: LANGUAGE, extensions: ['.rk'] })
  // What editors/vscode/language-configuration.json gives VS Code, but for its regular
  // expressions.
  monaco.languages.setLanguageConfiguration(LANGUAGE, {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"', notIn: ['string', 'comment'] },
      { open: "'", close: "'", notIn: ['string', 'comment'] },
      { open: '`', close: '`', notIn: ['string', 'comment'] },
    ],
    surroundingPairs: ['{}', '[]', '()', '""', "''", '``', '<>'].map(([open, close]) => ({
      open: open!,
      close: close!,
    })),
  })
  applyPageTheme()
}

async function check(model: monaco.editor.ITextModel) {
  services ??= import('./language-service.ts').then((module) => {
    module.registerCompletion(LANGUAGE)

    return module
  })

  const module = await services

  if (!model.isDisposed()) module.check(model)
}

/** Creates the editor in `host`, which it fills; the page gives the host its size. */
export function createEditor(host: HTMLElement, options: EditorOptions): Editor {
  setUp()

  const style = getComputedStyle(host)
  const editor = monaco.editor.create(host, {
    value: options.value,
    language: LANGUAGE,
    ariaLabel: options.label,
    automaticLayout: true,
    fontFamily: style.getPropertyValue('--rui-mono'),
    fontSize: 13,
    lineHeight: 1.6,
    tabSize: 4,
    insertSpaces: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    scrollbar: { useShadows: false },
    padding: { top: 14, bottom: 14 },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    renderLineHighlight: 'line',
    // The colors of brackets are those of the examples on the page.
    bracketPairColorization: { enabled: false },
    fixedOverflowWidgets: true,
  })
  const model = editor.getModel()!
  let timer: ReturnType<typeof setTimeout> | undefined
  let startup: ReturnType<typeof setTimeout> | undefined

  // Monaco passes a service accessor, which the playground would interpret as a trace request.
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => options.onRun())
  // The editor measures its font, which may still be loading.
  void document.fonts.ready.then(() => monaco.editor.remeasureFonts())
  function diagnose() {
    void check(model).catch((error) => console.warn('could not load Rook diagnostics:', error))
  }

  // Give Monaco a frame to paint and receive focus before loading the grammar and compiler.
  const frame = requestAnimationFrame(() => {
    startup = setTimeout(() => {
      highlighting ??= import('./textmate.ts').then((module) =>
        module.registerHighlighting(LANGUAGE),
      )
      void highlighting.catch((error) => console.warn('could not load Rook highlighting:', error))
      if (timer === undefined) diagnose()
    }, 0)
  })

  editor.onDidChangeModelContent(() => {
    options.onChange(editor.getValue())
    clearTimeout(timer)
    timer = setTimeout(diagnose, DELAY)
  })

  return {
    setValue(value) {
      if (value !== editor.getValue()) editor.setValue(value)
    },
    focus(start, end) {
      const from = model.getPositionAt(start)
      const to = model.getPositionAt(end)

      editor.setSelection(new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column))
      editor.revealPosition(to)
      editor.focus()
    },
    dispose() {
      cancelAnimationFrame(frame)
      clearTimeout(startup)
      clearTimeout(timer)
      editor.dispose()
    },
  }
}
