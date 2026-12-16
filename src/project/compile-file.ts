import { readFileSync } from 'node:fs'
import type { CompileResult, CoreCompileOptions, Markup } from '../compiler/compile.ts'
import { compile, compileWithDependencies } from './compile.ts'
import type { WatchDependencies } from './file-version.ts'
import { SourceFile } from '../compiler/source.ts'
import { formatTerminalDiagnostic } from './terminal-diagnostics.ts'

// Compiling a file for the CLI: errors become one exception with the messages for the terminal.

/** Compile errors, already formatted for the terminal. */
export class CompileError extends Error {}

/** Compiles a file; prints its warnings unless `quiet`, throws a CompileError on errors. */
export function compileFile(
  path: string,
  options: {
    rewriteImports: boolean
    typeCheck: boolean
    strictSharedAccess?: boolean | undefined
    markup?: Markup | undefined
    quiet?: boolean
    explain?: CoreCompileOptions['explain']
    trace?: boolean
    /** Where the worker module of `go` is, and what its worker imports first (bun.ts). */
    workerUrl?: string
    nodeLoader?: string
    watchDependencies?: ((dependencies: WatchDependencies) => void) | undefined
  },
): CompileResult {
  const source = readFileSync(path, 'utf8')
  const { quiet, watchDependencies, ...compileOptions } = options
  const input = { filename: path, ...compileOptions }
  const result = watchDependencies
    ? compileWithDependencies(source, input, watchDependencies)
    : compile(source, input)
  const file = new SourceFile(path, source)

  if (!quiet) {
    for (const warning of result.warnings) {
      console.warn(`${formatTerminalDiagnostic(file, warning, 'warning')}\n`)
    }
  }

  if (result.diagnostics.length > 0) {
    throw new CompileError(
      result.diagnostics.map((d) => formatTerminalDiagnostic(file, d)).join('\n\n'),
    )
  }

  return result
}
