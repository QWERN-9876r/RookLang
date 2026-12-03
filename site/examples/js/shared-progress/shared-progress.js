// One shared buffer holds a short JSON report. Every thread uses the same lock.
function sharedProgress(buffer) {
  const header = new Int32Array(buffer, 0, 2)
  const bytes = new Uint8Array(buffer, header.byteLength)
  const encoder = new globalThis.TextEncoder()
  const decoder = new globalThis.TextDecoder()

  function write(progress) {
    const packed = encoder.encode(JSON.stringify(progress))

    bytes.set(packed)
    Atomics.store(header, 1, packed.length)
  }

  async function access(action) {
    while (Atomics.compareExchange(header, 0, 0, 1) !== 0) {
      if (typeof Atomics.waitAsync === 'function') await Atomics.waitAsync(header, 0, 1).value
      else await new Promise((resolve) => setTimeout(resolve, 0))
    }

    try {
      return action(JSON.parse(decoder.decode(bytes.slice(0, Atomics.load(header, 1)))))
    } finally {
      Atomics.store(header, 0, 0)
      Atomics.notify(header, 0)
    }
  }

  return { write, access }
}

async function scan(source, entries, delay, publish) {
  await new Promise((resolve) => setTimeout(resolve, delay))

  await publish({
    source,
    checked: entries.length,
    rejected: entries.filter((entry) => entry < 0).length,
  })
}

function addReport(progress, report) {
  progress.reports.push(report)
  progress.checked += report.checked
  progress.rejected += report.rejected
}

const initial = { reports: [], checked: 0, rejected: 0 }
const status = document.createElement('dl')
const bar = document.createElement('progress')
const log = document.createElement('ol')
const mode = document.createElement('p')

status.dataset.sharedProgress = 'true'
status.setAttribute('aria-live', 'polite')
status.setAttribute('aria-atomic', 'true')
bar.setAttribute('aria-label', 'Batches')
bar.max = 2
bar.value = 0

const values = ['Checked', 'Rejected', 'Batches'].map((name, index) => {
  const group = document.createElement('div')
  const label = document.createElement('dt')
  const value = document.createElement('dd')

  label.textContent = name
  value.textContent = index === 2 ? '0 / 2' : '0'
  group.append(label, value)
  status.append(group)

  return value
})

mode.hidden = true
document.body.append(status, bar, log, mode)

const buffer = typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(4096) : null
const progress = buffer ? sharedProgress(buffer) : null

progress?.write(initial)

const snapshot = () => (progress ? progress.access((data) => data) : initial)
const code = `
  const sharedProgress = ${sharedProgress};
  const scan = ${scan};
  const addReport = ${addReport};
  self.onmessage = async ({ data: [buffer, source, entries, delay] }) => {
    const progress = sharedProgress(buffer);
    await scan(source, entries, delay, report => progress.access(state => {
      addReport(state, report);
      progress.write(state);
    }));
    self.postMessage(null);
  };
`

const url = buffer
  ? URL.createObjectURL(new globalThis.Blob([code], { type: 'text/javascript' }))
  : null

function start(source, entries, delay) {
  if (!url) return scan(source, entries, delay, (report) => addReport(initial, report))

  const worker = new Worker(url)

  return new Promise((resolve, reject) => {
    worker.onmessage = resolve
    worker.onerror = reject
    worker.postMessage([buffer, source, entries, delay])
  }).finally(() => worker.terminate())
}

const north = start('North', [10, -1, 18], 160)
const south = start('South', [-5, 22], 850)

try {
  for (const [source, task] of [
    ['North', north],
    ['South', south],
  ]) {
    await task

    const line = document.createElement('li')

    const { checked, rejected, reports } = await snapshot()

    values[0].textContent = String(checked)
    values[1].textContent = String(rejected)
    values[2].textContent = `${reports.length} / 2`
    bar.value = reports.length
    line.textContent = `${source} · Checked ${checked} · rejected ${rejected}`
    log.append(line)
    mode.textContent = progress
      ? 'Web Worker · shared memory'
      : 'Owning thread · shared memory unavailable'
    mode.hidden = false
  }

  console.log(await snapshot())
} finally {
  if (url) URL.revokeObjectURL(url)
}
