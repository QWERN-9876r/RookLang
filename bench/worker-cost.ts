// Alternate two compilers in one browser process. Each document has a new
// realm and worker pool. Keep the scheduler workload and observer identical.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cpus, loadavg } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { openTab } from '../scripts/chrome.ts'
import { compileModule } from '../src/compiler/compile.ts'

const root = process.env['ROOK_BENCH_ROOT']

if (!root) throw Error('set ROOK_BENCH_ROOT to the reference checkout')

const old = (await import(pathToFileURL(resolve(root, 'src/compiler/compile.ts')).href)) as {
  compileModule: typeof compileModule
}
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const source = read('scheduler.rk')
const measure = read('scheduler.js')
const files = new Map<string, string>()
const sizes: Record<string, unknown> = {}

for (const [version, compile] of [
  ['old', old.compileModule],
  ['new', compileModule],
] as const) {
  const result = compile(source, {
    runtime: 'inline',
    workerUrl: './worker.js',
    sourceName: 'scheduler.rk',
  })

  if (result.diagnostics.length || !result.worker) throw Error(JSON.stringify(result.diagnostics))

  const worker = result.worker

  files.set(version + '/measure.js', measure)
  files.set(version + '/workloads.js', result.code)
  files.set(version + '/worker.js', worker)
  // The extra message is used only in the isolated startup sample. It
  // measures module evaluation separately from fetch and parsing.
  files.set(
    version + '/boot.js',
    'const $$bootStart = performance.now();\n' +
      worker +
      '\npostMessage({boot:performance.now()-$$bootStart});',
  )
  sizes[version] = { bytes: Buffer.byteLength(worker), gzip: gzipSync(worker).length }
}

function cpu() {
  let total = 0,
    idle = 0

  for (const { times } of cpus()) {
    idle += times.idle
    total += times.user + times.sys + times.idle + times.irq + times.nice
  }

  return { total, idle }
}

async function quiet() {
  for (let i = 0; i < 240; i++) {
    const start = cpu()

    await sleep(500)

    const end = cpu()
    const idle = (end.idle - start.idle) / (end.total - start.total)

    if (idle >= 0.7) return { idle, load: loadavg()[0] }
  }

  throw Error('CPU remained busy for two minutes')
}

const startup = `(async()=>{
 let hello,worker
 const boot=new Promise(resolve=>{
   window.Worker=class extends Worker{
     constructor(url,options){
       super(new URL('boot.js',url),options)
       worker=this
       this.addEventListener('message',event=>{
         if(event.data.hello)hello=performance.now()
         if('boot' in Object(event.data)){event.stopImmediatePropagation();resolve(event.data.boot)}
       })
     }
   }
 })
 const mod=await import('./workloads.js')
 const start=performance.now()
 if(await mod.sequential(1)!==0)throw Error('unexpected result')
 const ms=performance.now()-start
 const init=await boot
 worker.terminate()
 return {ms,init,hello:hello-start}
})()`

const server = createServer((req, res) => {
  const [, version, , file] = req.url!.split('/')
  const body = file ? files.get(version + '/' + file) : '<!doctype html><title>Worker cost</title>'

  res.writeHead(body ? 200 : 404, {
    'Cache-Control': 'no-store',
    'Content-Type': file ? 'text/javascript' : 'text/html',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  })
  res.end(body)
})

server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const tab = await openTab()
  const { port } = server.address() as AddressInfo
  const pairs = []

  try {
    const cold = process.argv.includes('--cold')
    const count = cold ? 31 : 15
    const browser = await tab.evaluate<string>('navigator.userAgent')

    for (let i = 0; i < count; i++) {
      const pair: Record<string, unknown> = {}

      for (const key of i % 2 ? ['new', 'old'] : ['old', 'new']) {
        await tab.open(`http://127.0.0.1:${port}/${key}/${i}/`)

        const before = await quiet()
        const sample = await tab.evaluate(
          cold ? startup : "import('./measure.js').then(mod=>mod.measure(10000))",
        )

        pair[key] = { before, sample }
      }

      pairs.push(pair)
      console.error('pair', i + 1, 'of', count)
    }

    console.log(JSON.stringify({ browser, sizes, pairs }, null, 2))
  } finally {
    await tab.close()
  }
} finally {
  server.close()
}
