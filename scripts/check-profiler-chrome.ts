import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer as vite } from 'vite'
import { serveDevelopment } from '../src/project/development/server.ts'
import { rook } from '../src/vite.ts'
import { openTab, type Tab } from './chrome.ts'

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

type Event = {
  seq: number
  kind: string
  ids: string[]
  data: {
    phase?: string
    request?: { mode: string }
    fields?: [string, unknown][]
    senders?: unknown[]
    receivers?: { wait?: string }[]
    state?: string
    value?: { count?: number } | number
  }
}

async function origin(server: Server) {
  if (!server.listening) {
    await new Promise<void>((ready, fail) => {
      server.once('listening', ready)
      server.once('error', fail)
    })
  }

  const address = server.address()

  assert(address && typeof address === 'object')

  return `http://127.0.0.1:${address.port}/`
}

async function check(tab: Tab, label: string, url: string, development: boolean) {
  await tab.open(url)

  const result = await tab.evaluate<{ complete: boolean; bridge: boolean; events: Event[] }>(
    `new Promise(resolve => {
      const bridge = globalThis[Symbol.for('rook.inspector.v1')];
      const events = [];
      let attempts = 0;
      let released = false;
      const timer = setInterval(() => {
        events.push(...(bridge?.read('test')?.events ?? []));
        const ready = !bridge || (
          events.some(e => e.kind === 'mutex wait' && e.data.request.mode === 'write') &&
          events.some(e => e.data.receivers?.some(r => r.wait))
        );
        const button = document.querySelector('#proceed');
        if (button && ready && !released) {
          released = true;
          button.click();
        }
        const complete = document.body.textContent === 'complete';
        if (complete || ++attempts > 100) {
          clearInterval(timer);
          resolve({ complete, bridge: Boolean(bridge), events });
        }
      }, 50);
    })`,
  )

  assert(result.complete, `${label}: fixture did not finish`)
  assert.equal(result.bridge, development, `${label}: development bridge`)

  if (development) {
    const { events } = result
    const mutexes = events.filter((event) => event.kind.startsWith('mutex '))
    const wait = mutexes.find(
      (event) => event.data.phase === 'wait' && event.data.request?.mode === 'write',
    )

    assert.equal(events[0]?.kind, 'snapshot')
    assert(wait, 'waiting writer')
    assert.equal(
      mutexes.filter(
        (event) =>
          event.seq < wait.seq &&
          event.ids[0] === wait.ids[0] &&
          event.data.phase === 'acquire' &&
          event.data.request?.mode === 'read',
      ).length,
      2,
    )
    assert(
      mutexes.some(
        (event) =>
          event.seq > wait.seq &&
          event.data.request?.mode === 'write' &&
          event.data.phase === 'acquire',
      ),
    )
    assert(
      events.some((event) => event.kind === 'channel sender queued' && event.data.senders?.length),
    )
    assert(events.some((event) => event.data.receivers?.some((receiver) => receiver.wait)))
    assert(events.some((event) => event.data.state === 'timer'))
    assert(
      events.some(
        (event) =>
          event.kind === 'structure updated' &&
          typeof event.data.value === 'object' &&
          event.data.value.count === 10,
      ),
    )

    const structure = events.find((event) => event.kind === 'structure allocated')

    assert(structure?.data.fields?.some(([name]) => name === 'count'))

    const arrays = events.filter((event) => event.kind === 'array allocated')

    assert.equal(arrays.length, 1)
    assert(
      events.some(
        (event) =>
          event.kind === 'array updated' &&
          event.ids[0] === arrays[0]?.ids[0] &&
          event.data.value === 10,
      ),
    )
  }

  console.log(`${label}: passed`)
}

async function checkCatalog(tab: Tab) {
  const site = await vite({
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  })

  try {
    await site.listen()

    const address = site.resolvedUrls?.local[0]

    assert(address)
    await tab.open(new URL('examples/catalog-relay/', address).href)

    const result = await tab.evaluate<{
      status: string
      allocated: boolean
      worker: boolean
      structures: number
    }>(
      `(async () => {
        const delay = () => new Promise(resolve => setTimeout(resolve, 100));
        for (let i = 0; i < 80 && !document.querySelector('.lab-run'); i++) await delay();
        const lab = document.querySelector('[data-memory-benchmark]');
        const bridge = globalThis[Symbol.for('rook.inspector.v1')];
        if (!lab || !bridge) return { status: 'Catalog relay did not load' };
        const [payload, steps] = lab.querySelectorAll('select');
        payload.value = '8';
        payload.dispatchEvent(new Event('change', { bubbles: true }));
        steps.value = '16';
        steps.dispatchEvent(new Event('change', { bubbles: true }));
        const run = lab.querySelector('.lab-run');
        const events = [];
        const read = batch => { for (const event of batch?.events ?? []) events.push(event); };

        bridge.start('catalog', { long: true });
        run.click();
        for (let i = 0; i < 120 && run.disabled; i++) {
          await delay();
          read(bridge.read('catalog'));
        }
        read(bridge.stop('catalog'));
        return {
          status: lab.querySelector('.lab-status').textContent,
          allocated: events.some(event => event.kind === 'structure allocated' && event.data.allocated > 0),
          structures: new Set(events.filter(event => event.kind === 'structure allocated').flatMap(event => event.ids)).size,
          worker: events.some(event => event.kind === 'structure updated' && event.thread !== 'main'),
        };
      })()`,
    )

    assert.match(result.status, /^Verified/)
    assert(result.allocated && result.worker, 'Catalog relay shared memory must be visible')
    assert.equal(result.structures, 4, 'Catalog relay must reuse its four shared structures')
    console.log('Site dev sandbox: passed')
  } finally {
    await site.close()
  }
}

const directory = mkdtempSync(join(tmpdir(), 'rook-profiler-chrome-'))
const entry = join(directory, 'main.rk')

copyFileSync(new URL('../tests/fixtures/profiler.rk', import.meta.url), entry)
writeFileSync(join(directory, 'index.html'), '<script type="module" src="./main.rk"></script>')
writeFileSync(join(directory, 'package.json'), JSON.stringify({ rook: { markup: true } }))

const config = { configFile: false as const, root: directory, logLevel: 'error' as const }
const dev = await vite({
  ...config,
  plugins: [rook({ declarations: false })],
  server: { host: '127.0.0.1', headers, port: 0 },
})
const standalone = serveDevelopment(entry, true, true)
const builds = createServer((request, response) => {
  const match = /^\/(development|production)\/(?:assets\/[\w.-]+\.js)?$/.exec(request.url ?? '')

  if (!match) {
    response.writeHead(404).end()

    return
  }

  const path = match[0].endsWith('/') ? match[0] + 'index.html' : match[0]

  void readFile(join(directory, path)).then(
    (body) =>
      response
        .writeHead(200, {
          ...headers,
          'Content-Type': path.endsWith('.html') ? 'text/html' : 'text/javascript',
        })
        .end(body),
    () => response.writeHead(404).end(),
  )
})

try {
  await dev.listen()
  builds.listen(0, '127.0.0.1')

  const base = await origin(builds)
  const tab = await openTab()

  try {
    await tab.beforeLoad(
      "globalThis[Symbol.for('rook.inspector.start.v1')] = { id: 'test', options: { values: true } };",
    )

    const viteUrl = dev.resolvedUrls?.local[0]

    assert(viteUrl)
    await check(tab, 'Vite development server', viteUrl, true)
    await check(tab, 'Standalone development', await origin(standalone), true)
    for (const mode of ['development', 'production']) {
      await build({
        ...config,
        base: './',
        mode,
        plugins: [rook({ profile: true, declarations: false })],
        build: {
          outDir: mode,
          minify: false,
          sourcemap: true,
          rolldownOptions: { treeshake: false },
        },
        worker: { rolldownOptions: { treeshake: false } },
      })
      await check(tab, `Vite ${mode} build`, base + mode + '/', mode === 'development')
    }

    await checkCatalog(tab)
  } finally {
    await tab.close()
  }
} finally {
  await dev.close()
  standalone.close()
  builds.close()
  rmSync(directory, { recursive: true, force: true })
}
