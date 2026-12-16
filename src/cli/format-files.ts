import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { displayPath, findRookFiles } from '../project/build.ts'
import type { Markup } from '../compiler/compile.ts'
import { CompileError } from '../project/compile-file.ts'
import { markupFor } from '../project/config.ts'
import { format } from '../language-service/format.ts'
import { SourceFile } from '../compiler/source.ts'
import { formatTerminalDiagnostic } from '../project/terminal-diagnostics.ts'

export function formatFiles(entries: string[], options: { markup?: Markup; check: boolean }): void {
  const files = new Set(
    entries.flatMap((path) => (statSync(path).isDirectory() ? findRookFiles(path) : [path])),
  )
  const edits = new Map<string, string>()
  const errors: string[] = []

  for (const path of files) {
    if (!path.endsWith('.rk')) {
      errors.push(`not a .rk file: ${path}`)
      continue
    }

    const text = readFileSync(path, 'utf8')
    const result = format(text, { markup: options.markup ?? markupFor(path) })
    const source = new SourceFile(displayPath(path), text)

    errors.push(
      ...result.diagnostics.map((diagnostic) => formatTerminalDiagnostic(source, diagnostic)),
    )
    if (result.code !== text) edits.set(path, result.code)
  }

  if (errors.length > 0) throw new CompileError(errors.join('\n\n'))
  if (options.check && edits.size > 0)
    throw new CompileError(
      [...edits.keys()].map((path) => `needs formatting: ${displayPath(path)}`).join('\n'),
    )

  for (const [path, code] of edits) writeFileSync(path, code)
}
