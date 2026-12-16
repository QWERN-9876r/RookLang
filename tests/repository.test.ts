import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { preProcessFile } from 'typescript'
import { describe, expect, it } from 'vitest'

// Rules for the repository itself.

const root = new URL('..', import.meta.url).pathname

/** Files with code: what people write and read, not generated files or prose. */
const CODE = /\.(ts|js|rk|css|html|json)$/
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '.git', '.vscode'])
const SKIPPED_FILES = new Set(['package-lock.json'])

function codeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')
        ? []
        : codeFiles(path)
    }

    return CODE.test(entry.name) && !SKIPPED_FILES.has(entry.name) ? [path] : []
  })
}

function imports(path: string): string[] {
  return preProcessFile(readFileSync(path, 'utf8'), true, true).importedFiles.map(
    ({ fileName }) => fileName,
  )
}

describe('repository', () => {
  it('has no code file longer than 400 lines', () => {
    const long = codeFiles(root)
      .map((path) => ({
        path: relative(root, path),
        lines: readFileSync(path, 'utf8').split('\n').length - 1,
      }))
      .filter((file) => file.lines > 400)
      .map((file) => `${file.path}: ${file.lines} lines`)

    expect(long).toEqual([])
  })

  it('keeps the portable compiler and browser adapters independent of the Node host', () => {
    const src = join(root, 'src')
    const compiler = join(src, 'compiler')
    const browserLibrary = join(src, 'browser-library')
    const portable = [
      join(src, 'browser.ts'),
      join(src, 'language-service/completion.ts'),
      join(src, 'language-service/format.ts'),
      join(src, 'runtime/sources.ts'),
    ]
    const modules = [...portable, ...codeFiles(compiler), ...codeFiles(browserLibrary)]
    const forbidden = modules.flatMap((file) =>
      imports(file).flatMap((specifier) => {
        const target = resolve(dirname(file), specifier)
        const local = specifier.startsWith('./') || specifier.startsWith('../')
        const allowed =
          local &&
          (target.startsWith(compiler + sep) ||
            target.startsWith(browserLibrary + sep) ||
            portable.includes(target))

        return allowed ? [] : [`${relative(root, file)} → ${specifier}`]
      }),
    )

    expect(forbidden).toEqual([])
  })

  it('keeps the standard runtime independent of the development runtime', () => {
    const runtime = join(root, 'src/runtime')
    const development = join(runtime, 'development') + sep
    const forbidden = codeFiles(runtime)
      .filter((file) => file.endsWith('.js') && !file.startsWith(development))
      .flatMap((file) =>
        imports(file)
          .filter(
            (specifier) =>
              specifier.startsWith('virtual:rook-runtime-development/') ||
              resolve(dirname(file), specifier).startsWith(development),
          )
          .map((specifier) => `${relative(root, file)} → ${specifier}`),
      )

    expect(forbidden).toEqual([])
  })
})
