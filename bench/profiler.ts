import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTab } from '../scripts/chrome.ts'
import { serveDevelopment } from '../src/project/development/server.ts'

const source = `const values = make(uint32[], 65536, shared)
func step() number {
  const started = performance.now()
  for let i = 0; i < 2048; i++ {
    values[i * 17 % values.length] = i
  }
  return performance.now() - started
}
document.body.append(<button onClick={document.body.dataset.ms = String(step())}>Run</button>)
`

const directory = mkdtempSync(join(tmpdir(), 'rook-profiler-bench-'))
const entry = join(directory, 'main.rk')

writeFileSync(entry, source)

const server = serveDevelopment(entry, true, true)

try {
  await new Promise<void>((ready, fail) => {
    server.once('listening', ready)
    server.once('error', fail)
  })

  const address = server.address()

  if (!address || typeof address === 'string') throw new Error('expected a local TCP address')

  const tab = await openTab()

  try {
    await tab.open(`http://127.0.0.1:${address.port}/`)

    const measurements = await tab.evaluate(`(() => {
      const bridge = globalThis[Symbol.for('rook.inspector.v1')];
      const button = document.querySelector('button');
      if (!bridge || !button) throw new Error('benchmark application did not load');
      const modes = [
        ['idle development', null],
        ['metadata', { values: false }],
        ['exact values', { values: true }],
        ['long mode values', { values: true, long: true }],
      ];
      return modes.map(([mode, options]) => {
        const times = [];
        const starts = [];
        let events = 0;
        for (let i = 0; i < 11; i++) {
          const start = performance.now();
          if (options) bridge.start(mode, options);
          if (i) starts.push(performance.now() - start);
          button.click();
          if (i) times.push(Number(document.body.dataset.ms));
          const batch = options && bridge.stop(mode);
          if (batch?.stopped) throw new Error(batch.stopped);
          events = batch?.events.length ?? 0;
        }
        times.sort((a,b) => a - b);
        starts.sort((a,b) => a - b);
        return { mode, medianWriteMs: times[5], medianStartMs: starts[5], events };
      });
    })()`)

    console.table(measurements)
  } finally {
    await tab.close()
  }
} finally {
  server.close()
  rmSync(directory, { recursive: true, force: true })
}
