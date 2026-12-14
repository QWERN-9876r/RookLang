import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { compileForBrowserDevelopment } from './index.ts'
import type { Markup } from './compile.ts'
import { formatDiagnostic } from './diagnostics.ts'
import { DEVELOPMENT_RUNTIME } from './runtime-module.ts'
import { SourceFile } from './source.ts'

const developmentDirectory = new URL('../src/runtime/development/', import.meta.url)

export async function developmentRuntime(name: string): Promise<string> {
  if (!/^[\w-]+\.js$/.test(name)) throw new Error('invalid development runtime module')

  try {
    return await readFile(new URL(name, developmentDirectory), 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error

    return readFile(new URL('../' + name, developmentDirectory), 'utf8')
  }
}

const runtimePath = '/.rook/runtime/'
const workerSuffix = '.goroutines.js'
const mime = new Map([
  ['.js', 'text/javascript'],
  ['.mjs', 'text/javascript'],
  ['.css', 'text/css'],
  ['.html', 'text/html'],
  ['.json', 'application/json'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
])

export function serveDevelopment(entry: string, markup: Markup | undefined, typeCheck: boolean) {
  const root = dirname(resolve(entry))
  const script = '/' + encodeURIComponent(basename(entry))
  const server = createServer((request, response) => {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')

    void serve(request.url ?? '/')
      .then(({ type, body }) => {
        response.setHeader('Content-Type', type)
        response.end(body)
      })
      .catch((error: unknown) => {
        response.statusCode =
          error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 404 : 400
        response.setHeader('Content-Type', 'text/plain; charset=utf-8')
        response.end(error instanceof Error ? error.message : 'could not serve the module')
      })
  })

  async function serve(url: string) {
    const path = decodeURIComponent(new URL(url, 'http://localhost').pathname)

    if (path === '/') {
      return {
        type: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><script type="module" src="${script}"></script>`,
      }
    }

    if (path.startsWith(runtimePath)) {
      return {
        type: 'text/javascript',
        body: await developmentRuntime(path.slice(runtimePath.length)),
      }
    }

    const worker = path.endsWith('.rk' + workerSuffix)
    const filename = resolve(root, '.' + (worker ? path.slice(0, -workerSuffix.length) : path))
    const local = relative(root, filename)

    if (local.startsWith('..') || isAbsolute(local)) throw new Error('path outside project')

    if (filename.endsWith('.rk')) {
      const source = await readFile(filename, 'utf8')
      const result = compileForBrowserDevelopment(
        source,
        {
          filename,
          markup,
          typeCheck,
          rewriteImports: false,
          workerUrl: './' + basename(filename) + workerSuffix,
        },
        local,
      )

      if (result.diagnostics.length) {
        const file = new SourceFile(local, source)

        throw new Error(result.diagnostics.map((item) => formatDiagnostic(file, item)).join('\n'))
      }

      const compiled = (worker ? result.worker : result.code) ?? ''

      return {
        type: 'text/javascript',
        body: compiled
          .replaceAll('from "' + DEVELOPMENT_RUNTIME, 'from "' + runtimePath)
          .replace('import "' + DEVELOPMENT_RUNTIME, 'import "' + runtimePath),
      }
    }

    return {
      type: mime.get(extname(filename)) ?? 'application/octet-stream',
      body: await readFile(filename),
    }
  }

  server.listen(0, '127.0.0.1', () => {
    const address = server.address()

    if (address && typeof address === 'object') {
      console.log(`Rook development server: http://127.0.0.1:${address.port}/`)
    }
  })

  return server
}
