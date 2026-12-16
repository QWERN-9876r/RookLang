import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CompileError } from '../compile-file.ts'
import { diagnoseRun } from '../../trace/run-diagnostics.ts'

// The process of `rook run`, started with `--import` of loader.ts: it runs the program and shows
// compile errors without a stack trace.

const mode = process.env['ROOK_RUN_DIAGNOSTICS']
const diagnostics = mode === undefined ? null : diagnoseRun(mode === 'trace')

void import(pathToFileURL(resolve(process.argv[2]!)).href).then(
  () => diagnostics?.end(),
  (err: unknown) => {
    diagnostics?.end()
    console.error(err instanceof CompileError ? err.message : err)
    process.exitCode = 1
  },
)
