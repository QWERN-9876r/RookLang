import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { compileModule } from '../src/compiler/compile.ts'
import { openTab } from '../scripts/chrome.ts'

interface Measurement {
  browser: string
  workers: number
  results: Record<string, { count: number; rook: number; js: number }>
}

const scheduler = process.argv[2] === '--scheduler'

async function measure(): Promise<Measurement> {
  const root = process.env['ROOK_BENCH_ROOT']
  const current = root && resolve(root, 'src/compiler/compile.ts')
  const compiler = root
    ? pathToFileURL(current && existsSync(current) ? current : resolve(root, 'src/compile.ts'))
    : new URL('../src/compiler/compile.ts', import.meta.url)
  const { compileModule: compile } = (await import(compiler.href)) as {
    compileModule: typeof compileModule
  }
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
  const sourceName = scheduler ? 'scheduler.rk' : 'workloads.rk'
  const compiled = compile(read(sourceName), {
    markup: true,
    runtime: 'inline',
    workerUrl: './workloads.worker.js',
    sourceName,
  })

  if (compiled.diagnostics.length > 0) {
    throw new Error(compiled.diagnostics.map((diagnostic) => diagnostic.message).join('\n'))
  }

  const probe = scheduler && process.argv.includes('--waits') ? read('waits.js') + '\n' : ''
  const files = new Map([
    ['/workloads.js', compiled.code],
    ['/workloads.worker.js', probe + (compiled.worker ?? '')],
    ...['measure.js', 'handwritten.js', 'worker.js'].map(
      (name) => ['/' + name, read(name)] as const,
    ),
  ])

  if (scheduler) files.set('/measure.js', read('scheduler.js'))

  const server = createServer((request, response) => {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    if (request.url === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.end(
        '<!doctype html><html lang="en"><title>Rook benchmarks</title><body></body></html>',
      )

      return
    }

    const source = files.get(request.url ?? '')

    response.writeHead(source === undefined ? 404 : 200, { 'Content-Type': 'text/javascript' })
    response.end(source)
  })

  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')

    const tab = await openTab()

    try {
      const { port } = server.address() as AddressInfo

      await tab.open(`http://127.0.0.1:${port}/`)

      if (scheduler && process.argv[3] === '--stress')
        return await tab.evaluate<Measurement>(
          'import("/measure.js").then((mod) => mod.measure(10000))',
        )

      return await tab.evaluate<Measurement>('import("/measure.js").then((mod) => mod.measure())')
    } finally {
      await tab.close()
    }
  } finally {
    server.close()
  }
}

function compare(current: Measurement, reference: Measurement): void {
  for (const [name, now] of Object.entries(current.results)) {
    const before = reference.results[name]

    if (!before || before.count !== now.count) {
      throw new Error(`missing comparable baseline for ${name}`)
    }

    // Allow timing noise on shared runners. The paired JS result controls for a slower runner.
    const growth = now.rook / before.rook
    const adjusted = growth / (now.js / before.js)

    if (now.rook - before.rook > 2 && growth > 1.2 && adjusted > 1.2) {
      console.error(
        `${name}: ${before.rook.toFixed(2)} → ${now.rook.toFixed(2)} ms (+${Math.round((growth - 1) * 100)}%)`,
      )
      process.exitCode = 1
    }
  }
}

const current = await measure()

console.log(JSON.stringify(current, null, 2))
if (!scheduler && process.argv[2]) {
  compare(current, JSON.parse(readFileSync(process.argv[2], 'utf8')) as Measurement)
}
