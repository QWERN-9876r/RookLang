import { browserLibrary } from './browser-library/library.ts'
import { compileModule, type Markup } from './compiler/compile.ts'
import { completeModule, type CompletionList } from './language-service/completion.ts'
import type { Diagnostic } from './compiler/diagnostics.ts'
import { SourceFile } from './compiler/source.ts'

// The playground compiler uses an offline library of types, and has no access to imported files.
// Completion uses the same checker as the language server.
// There is no package.json here: markup and components are on only with `{ markup: true }`.

export { tokenize } from './compiler/lexer/lexer.ts'
export { KEYWORDS } from './compiler/lexer/token.ts'
export type { Completion, CompletionList } from './language-service/completion.ts'

export interface BrowserDiagnostic {
  message: string
  /** 1-based position of the start of the problem. */
  line: number
  column: number
  /** 1-based position just after its end. */
  endLine: number
  endColumn: number
}

export interface BrowserCompileResult {
  /** The generated ES module; empty when there are diagnostics or emission is disabled. */
  code: string
  diagnostics: BrowserDiagnostic[]
  /** Problems that do not stop compilation. */
  warnings: BrowserDiagnostic[]
  /** The worker module of `go`, when the program has `go`. */
  worker?: string
}

export interface BrowserOptions {
  /** Check types without generating JavaScript. */
  emit?: boolean
  /** Markup and components; off by default, as in a package without them. */
  markup?: Markup
  /**
   * Import the runtime from "rooklang/runtime", the default, or put it into the module: code that
   * runs without imports, as in the playground, needs it there.
   */
  runtime?: 'import' | 'inline'
  /** Pass source locations to the runtime so a browser listener can record a live trace. */
  trace?: boolean
}

/** Compiles a program; `workerUrl` is where its worker module of `go` will be, if not next to it. */
export function compile(
  source: string,
  workerUrl?: string | null,
  options: BrowserOptions = {},
): BrowserCompileResult {
  const result = compileModule(source, {
    rewriteImports: false,
    emit: options.emit ?? true,
    workerUrl: workerUrl ?? undefined,
    markup: options.markup ?? false,
    runtime: options.runtime,
    trace: options.trace,
    library: browserLibrary(),
  })
  const file = new SourceFile('', source)
  const located = (diagnostic: Diagnostic) => {
    const end = file.position(diagnostic.end)

    return {
      message: diagnostic.message,
      ...file.position(diagnostic.start),
      endLine: end.line,
      endColumn: end.column,
    }
  }

  return {
    code: result.code,
    diagnostics: result.diagnostics.map(located),
    warnings: result.warnings.map(located),
    ...(result.worker === undefined ? {} : { worker: result.worker }),
  }
}

/** What can be written at `offset` of a program: names, properties, tags and attributes. */
export function complete(
  source: string,
  offset: number,
  options: BrowserOptions = {},
): CompletionList {
  return completeModule(source, offset, {
    markup: options.markup ?? false,
    library: browserLibrary(),
  })
}
