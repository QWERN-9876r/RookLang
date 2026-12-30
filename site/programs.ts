import { compile, type BrowserOptions } from '../src/browser.ts'

// The sandbox runs an AsyncFunction. Let Vite import the runtime once for the page and pass
// its bindings to that function. A Blob worker, in contrast, needs a runtime of its own.
export function buildProgram(source: string, options: BrowserOptions) {
  const result = compile(source, null, options)

  if (result.diagnostics.length)
    throw new Error(result.diagnostics.map((d) => d.message).join('\n'))

  const worker = result.worker
    ? compile(source, null, { ...options, runtime: 'inline' }).worker
    : ''
  const imports = [
    ...result.code.matchAll(
      /^import \{([\s\w$,]+)\} from (["'])(?:rooklang\/runtime(?:\/flatbuffers)?|three)\2;/gm,
    ),
  ]
  const bindings = imports.flatMap((match) =>
    match[1]!
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  )
  const body = imports.reduce((code, match) => code.replace(match[0], ''), result.code)
  const executable = 'const { ' + bindings.join(', ') + ' } = $$runtime;\n' + body
  const data = { code: options.trace ? '' : result.code, worker, errors: [], executable }

  return {
    data,
    imports: imports.map((match) => match[0]).join('\n'),
    value: `{ ...${JSON.stringify(data)}, runtime: { ${bindings.join(', ')} } }`,
  }
}
