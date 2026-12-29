#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build, displayPath, type BuildOptions } from './project/build.ts'
import { CompileError, compileFile } from './project/compile-file.ts'
import type { Markup } from './compiler/compile.ts'
import { markupFor } from './project/config.ts'
import type { Diagnostic } from './compiler/diagnostics.ts'
import { serveDevelopment } from './project/development/server.ts'
import { formatFiles } from './cli/format-files.ts'
import { InitConflict, initProject } from './cli/init.ts'
import { tokenize } from './compiler/lexer/lexer.ts'
import { parse } from './compiler/parser/parser.ts'
import { runFile } from './project/execution/run-file.ts'
import { SourceFile } from './compiler/source.ts'
import { formatTerminalDiagnostic } from './project/terminal-diagnostics.ts'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}
const { version } = manifest

const HELP = `Rook ${version}

Usage:
  rook build <file.rk | dir>...   Compile to .js files, with the .rk files they import
  rook check <file.rk | dir>...   Check types, including imports, without generating files
  rook run <file.rk>              Compile and run, with the .rk files it imports
  rook dev <file.rk>              Serve a standalone browser development build
  rook fmt <file.rk | dir>...     Format Rook sources
  rook init [dir]                Create a Vite and Vitest project
  rook tokens <file.rk>           Print lexer tokens (for debugging)
  rook ast <file.rk>              Print the syntax tree (for debugging)

Options:
      --check           fmt: report files that need formatting
      --out-dir <dir>   build: write the .js files to <dir>, keeping the folder structure
                        (by default they go next to the .rk files)
      --explain         build: print module paths and component inlining decisions to stderr
      --css             build: write styles to a stylesheet beside each JS module
      --stdout          build: print the JS of a single file instead of writing files
      --no-source-map   build: do not write the source maps, app.js.map
      --trace           run: report live goroutines and their wait locations on exit
      --watch           run: run again when a file of the program changes
      --strict-shared-access  build/check: treat shared-lock warnings as errors
      --no-check        Skip type checking
      --markup          Turn markup and components on; by default they are on where the
                        package.json has "rook": { "markup": true }
      --no-markup       Turn them off
  -h, --help            Show this help
  -v, --version         Show version`

/** A mistake in how the CLI was called. */
class UsageError extends Error {}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'out-dir': { type: 'string' },
      check: { type: 'boolean' },
      stdout: { type: 'boolean' },
      css: { type: 'boolean' },
      explain: { type: 'boolean' },
      'no-check': { type: 'boolean' },
      'strict-shared-access': { type: 'boolean' },
      'no-source-map': { type: 'boolean' },
      watch: { type: 'boolean' },
      trace: { type: 'boolean' },
      markup: { type: 'boolean' },
      'no-markup': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })

  if (values.version) {
    console.log(version)

    return
  }

  const [command, ...files] = positionals

  if (values.help || !command) {
    console.log(HELP)

    return
  }

  if (command === 'init') {
    if (files.length > 1) throw new UsageError('"init" takes at most one directory')
    if (Object.keys(values).length > 0) throw new UsageError('"init" takes no options')

    const directory = resolve(initBase(), files[0] ?? '.')

    initProject(directory, manifest)
    console.log(
      `Rook project created in ${directory}. Run npm install, then npm run dev or npm run build.`,
    )

    return
  }

  if (files.length === 0) throw new UsageError(`missing input file for "${command}"`)
  for (const path of files) {
    if (!existsSync(path)) throw new UsageError(`file not found: ${path}`)
  }

  if (command !== 'build' && command !== 'check' && command !== 'fmt' && files.length > 1) {
    throw new UsageError(`"${command}" takes a single file`)
  }

  const file = files[0]!
  const typeCheck = !values['no-check']
  const strictSharedAccess = values['strict-shared-access']

  if (values.markup && values['no-markup']) {
    throw new UsageError('--markup and --no-markup cannot be used together')
  }

  if (strictSharedAccess && (!typeCheck || (command !== 'build' && command !== 'check'))) {
    throw new UsageError('--strict-shared-access needs a type-checked "build" or "check"')
  }

  // Unless one of them is given, each file takes the setting of its package.json (config.ts).
  const markup = values.markup ? true : values['no-markup'] ? false : undefined

  if (values.trace && command !== 'run') {
    throw new UsageError('--trace can only be used with "run"')
  }

  if (values.trace && process.versions['bun'] !== undefined) {
    throw new UsageError('--trace needs Node.js; run the CLI with Node 24 or newer')
  }

  if (values.explain && command !== 'build') {
    throw new UsageError('--explain can only be used with "build"')
  }

  if (values.css && (command !== 'build' || values.stdout)) {
    throw new UsageError('--css needs a build that writes files')
  }

  if (values.check && command !== 'fmt') throw new UsageError('--check can only be used with "fmt"')

  const reasons = new Set<string>()
  const explain: BuildOptions['explain'] = values.explain
    ? (file, decision) => {
        const { line, column } = file.position(decision.start)

        reasons.add(`${file.name}:${line}:${column}: ${decision.message}`)
      }
    : undefined

  switch (command) {
    case 'fmt':
      formatFiles(files, { markup, check: values.check === true })
      break

    case 'build':
      if (values.stdout) {
        if (files.length > 1 || statSync(file).isDirectory()) {
          throw new UsageError('--stdout needs a single .rk file')
        }

        const source = explain && new SourceFile(file, readFileSync(file, 'utf8'))

        process.stdout.write(
          compileFile(file, {
            rewriteImports: true,
            typeCheck,
            strictSharedAccess,
            markup,
            explain: source && explain ? (decision) => explain(source, decision) : undefined,
          }).code,
        )
      } else {
        buildFiles(files, {
          outDir: values['out-dir'],
          typeCheck,
          strictSharedAccess,
          markup,
          sourceMap: !values['no-source-map'],
          css: values.css,
          explain,
        })
      }

      for (const reason of reasons) console.error(reason)
      break

    case 'check':
      for (const option of ['no-check', 'no-source-map', 'out-dir', 'stdout', 'watch'] as const) {
        if (values[option] !== undefined)
          throw new UsageError(`--${option} cannot be used with "check"`)
      }

      buildFiles(files, { markup, emit: false, strictSharedAccess })
      break

    case 'dev':
      if (!file.endsWith('.rk')) throw new UsageError('"dev" needs a .rk entry file')
      serveDevelopment(file, markup, typeCheck)
      break

    case 'run':
      runFile(file, {
        typeCheck,
        markup,
        watch: values.watch === true,
        trace: values.trace === true,
      })
      break

    case 'tokens':
      printTokens(new SourceFile(file, readFileSync(file, 'utf8')))
      break

    case 'ast':
      printAst(new SourceFile(file, readFileSync(file, 'utf8')), markup ?? markupFor(file))
      break

    default:
      throw new UsageError(`unknown command "${command}"`)
  }
}

/** Reports diagnostics for the project and writes the requested outputs. */
function buildFiles(entries: string[], options: BuildOptions): void {
  for (const entry of entries) {
    if (!statSync(entry).isDirectory() && !entry.endsWith('.rk')) {
      throw new UsageError(`not a .rk file: ${entry}`)
    }
  }

  const { outputs, errors, warnings } = build(entries, options)

  for (const { file, diagnostics } of warnings) {
    for (const warning of diagnostics)
      console.warn(`${formatTerminalDiagnostic(file, warning, 'warning')}\n`)
  }

  if (errors.length > 0) {
    const messages = errors.flatMap(({ file, diagnostics }) =>
      diagnostics.map((diagnostic) => formatTerminalDiagnostic(file, diagnostic)),
    )

    throw new CompileError(messages.join('\n\n'))
  }

  for (const {
    source,
    output,
    code,
    declarations,
    css,
    worker,
    maps = [],
    schemas = [],
  } of outputs) {
    const extra = `${declarations ? ' + .d.ts' : ''}${css ? ' + .css' : ''}${worker ? ' + .worker.js' : ''}${maps.length > 0 ? ' + .js.map' : ''}${schemas.length > 0 ? ' + .fbs' : ''}`

    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, code)
    if (declarations) writeFileSync(declarations.output, declarations.code)
    if (css) writeFileSync(css.output, css.code)
    if (worker) writeFileSync(worker.output, worker.code)
    for (const map of maps) writeFileSync(map.output, map.code)
    for (const schema of schemas) writeFileSync(schema.output, schema.code)
    console.log(`${displayPath(source)} → ${displayPath(output)}${extra}`)
  }
}

function printTokens(file: SourceFile): void {
  const { tokens, diagnostics } = tokenize(file.text)

  for (const token of tokens) {
    const { line, column } = file.position(token.start)
    const text = token.kind === ';' && token.text === '' ? '(newline)' : JSON.stringify(token.text)

    console.log(`${line}:${column}`.padEnd(8) + token.kind.padEnd(16) + text)
  }

  reportDiagnostics(file, diagnostics)
}

function printAst(file: SourceFile, markup: Markup): void {
  const { program, diagnostics } = parse(file.text, { markup, preserveHooks: true })
  // Positions are left out and identifiers printed as plain names to keep the output readable.
  const compact = (key: string, value: unknown): unknown => {
    if (key === 'start' || key === 'end' || key === 'raw') return undefined
    if (typeof value === 'object' && value !== null && 'kind' in value && 'name' in value) {
      if (value.kind === 'Identifier') return value.name
    }

    return value
  }

  console.log(JSON.stringify(program, compact, 2))
  reportDiagnostics(file, diagnostics)
}

function initBase(): string {
  const cwd = process.cwd()
  const { INIT_CWD, npm_package_json } = process.env

  // npm run starts the script at the package root, even when called from a subdirectory.
  return INIT_CWD && isAbsolute(INIT_CWD) && npm_package_json && dirname(npm_package_json) === cwd
    ? INIT_CWD
    : cwd
}

function reportDiagnostics(file: SourceFile, diagnostics: Diagnostic[]): void {
  for (const diagnostic of diagnostics)
    console.error(`${formatTerminalDiagnostic(file, diagnostic)}\n`)
  if (diagnostics.length > 0) process.exitCode = 1
}

try {
  main()
} catch (err: unknown) {
  if (err instanceof CompileError) console.error(err.message)
  else if (err instanceof UsageError || err instanceof InitConflict)
    console.error(`rook: ${err.message}`)
  else console.error(err)
  process.exitCode = 1
}
