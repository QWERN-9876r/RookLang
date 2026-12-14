// A worker protocol and a shared binary layout implement the three strategies explicitly.
const workerSource = `
self.onmessage = ({ data }) => {
  const { mode, record } = data;
  if (mode === 0) {
    record.values = record.values.map(value => value + 1);
    record.revision++;
    self.postMessage(record);
  } else if (mode === 1) {
    self.postMessage(record.map(value => value + 1));
  } else {
    const values = new Float64Array(record, 0, 36);
    const revision = new Int32Array(record, 288, 1);
    for (let i = 0; i < values.length; i++) values[i]++;
    Atomics.add(revision, 0, 1);
    self.postMessage(null);
  }
};`
const url = URL.createObjectURL(new globalThis.Blob([workerSource], { type: 'text/javascript' }))
const workers = Array.from({ length: 4 }, () => new Worker(url))

URL.revokeObjectURL(url)

const call = (mode, record, step = 0) =>
  new Promise((resolve, reject) => {
    const worker = workers[step % 4]

    worker.onmessage = ({ data }) => resolve(data)
    worker.onerror = (error) => reject(new Error(error.message))
    worker.postMessage({ mode, record, step })
  })

const labels = {
  title: 'Эстафета каталога',
  payload: 'Данные на воркер',
  steps: 'Шаги',
  run: 'Запустить замер',
  modes: ['Копии объектов', 'Передача изменений', 'Общий буфер'],
  unavailable: 'Для общей памяти включите cross-origin isolation.',
  done: 'Проверено · медиана 5 запусков · бинарная раскладка вручную',
}
const panel = document.createElement('section')

panel.className = 'worker-lab'
panel.dataset.running = 'false'

const heading = document.createElement('h2')

heading.textContent = labels.title

const controls = document.createElement('div')

controls.className = 'lab-controls'

const size = document.createElement('select')

size.className = 'rui-select'
size.setAttribute('aria-label', labels.payload)
for (const value of [8, 64, 256, 1024]) {
  const label = value === 1024 ? '1 МиБ' : `${value} КиБ`

  size.add(new globalThis.Option(label, String(value)))
}

size.value = '1024'

const rounds = document.createElement('select')

rounds.className = 'rui-select'
rounds.setAttribute('aria-label', labels.steps)
for (const value of [16, 64, 256]) rounds.add(new globalThis.Option(String(value), String(value)))
rounds.value = '256'

const button = document.createElement('button')

button.className = 'lab-run'
button.textContent = labels.run
controls.append(size, rounds, button)

const report = document.createElement('p')

report.setAttribute('role', 'status')
report.className = 'lab-status'

const scene = document.createElement('div')

scene.className = 'lab-catalog'

const shards = Array.from({ length: 4 }, (_, lane) => {
  const shard = document.createElement('section')

  shard.className = 'lab-shard'
  shard.dataset.active = 'false'

  const header = document.createElement('header')

  header.className = 'lab-shard-head'

  const title = document.createElement('div')

  title.className = 'lab-shard-title'

  const rook = document.createElement('span')

  rook.className = 'lab-rook'
  rook.textContent = '♜'
  rook.setAttribute('aria-hidden', 'true')

  const labels = document.createElement('span')
  const name = document.createElement('strong')

  name.textContent = `Сегмент ${lane + 1}`

  const description = document.createElement('small')

  description.textContent = `Горутина ${lane + 1} · 36 записей`
  labels.append(name, description)
  title.append(rook, labels)

  const revision = document.createElement('span')

  revision.className = 'lab-revision'

  const revisionName = document.createElement('small')

  revisionName.textContent = 'рев.'

  const revisionValue = document.createElement('strong')

  revisionValue.textContent = '0'
  revision.append(revisionName, revisionValue)
  header.append(title, revision)

  const grid = document.createElement('div')

  grid.className = 'lab-tiles'
  grid.setAttribute('role', 'img')
  grid.setAttribute('aria-label', `Сегмент ${lane + 1}: 36 записей, обновлений каждой — 0`)

  const tiles = Array.from({ length: 36 }, (_, item) => {
    const tile = document.createElement('span')

    tile.className = 'lab-tile'
    tile.style.setProperty('--tile-level', '0')
    tile.title = `Запись ${item * 4 + lane + 1}: 0`
    grid.append(tile)

    return tile
  })

  shard.append(header, grid)
  scene.append(shard)

  return { element: shard, revision: revisionValue, grid, tiles }
})
const results = document.createElement('div')

results.className = 'lab-results'

const rows = labels.modes.map((mode, index) => {
  const row = document.createElement('div')

  row.className = 'lab-result'
  row.dataset.strategy = String(index)

  const label = document.createElement('div')

  label.className = 'lab-result-label'

  const title = document.createElement('strong')

  title.textContent = mode

  const value = document.createElement('span')

  value.textContent = '—'
  label.append(title, value)

  const track = document.createElement('div')

  track.className = 'lab-track'

  const bar = document.createElement('div')

  bar.style.width = '0%'
  track.append(bar)
  row.append(label, track)
  results.append(row)

  return { row, value, bar }
})

panel.append(heading, scene, controls, report, results)
document.body.append(panel)

function share(record) {
  const metadata = new globalThis.TextEncoder().encode(record.description)
  const buffer = new SharedArrayBuffer(296 + metadata.length)

  new Float64Array(buffer, 0, 36).set(record.values)
  new Int32Array(buffer, 288, 1)[0] = record.revision
  new Uint8Array(buffer, 296).set(metadata)

  return buffer
}

button.onclick = async () => {
  button.disabled = size.disabled = rounds.disabled = true
  panel.dataset.running = 'true'
  shards.forEach(({ element }) => {
    element.dataset.active = 'true'
  })
  rows.forEach(({ value, bar }) => {
    value.textContent = '—'
    bar.style.width = '0%'
  })

  const sharedBuffers = []

  try {
    if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
      report.textContent = labels.unavailable

      return
    }

    const lanes = [0, 1, 2, 3]

    await Promise.all(
      lanes.map((lane) => call(0, { values: Array(36).fill(0), revision: 0 }, lane)),
    )
    await Promise.all(lanes.map((lane) => call(1, Array(36).fill(0), lane)))
    await Promise.all(
      lanes.map((lane) =>
        call(2, share({ values: Array(36).fill(0), revision: 0, description: '' }), lane),
      ),
    )

    const samples = [[], [], []]
    const description = 'Catalog metadata'.repeat(Number(size.value) * 64)

    for (let trial = 0; trial < 5; trial++) {
      for (let position = 0; position < 3; position++) {
        const mode = (trial + position) % 3

        rows.forEach(({ row }, index) => {
          row.dataset.active = String(index === mode)
        })
        report.textContent = `${labels.modes[mode]} · ${trial + 1} / 5`
        await new Promise((resolve) => setTimeout(resolve, 20))

        const initial = [...Array(144).fill(0)]
        const records = lanes.map((lane) => ({
          values: initial.filter((_, index) => index % 4 === lane),
          revision: 0,
          description,
        }))
        const shared = mode === 2 ? sharedBuffers : null

        if (shared) {
          if (shared.length === 0) shared.push(...records.map(share))
          for (const [lane, buffer] of shared.entries()) {
            new Float64Array(buffer, 0, 36).set(records[lane].values)
            new Int32Array(buffer, 288, 1)[0] = 0
          }
        }

        const start = performance.now()

        for (let wave = 0; wave < Number(rounds.value) / 4; wave++) {
          const updates = await Promise.all(
            lanes.map((lane) =>
              call(
                mode,
                mode === 0 ? records[lane] : mode === 1 ? records[lane].values : shared[lane],
                lane,
              ),
            ),
          )

          if (mode !== 2)
            updates.forEach((update, lane) => {
              if (mode === 0) records[lane] = update
              else {
                records[lane].values = update
                records[lane].revision++
              }
            })
        }

        const elapsed = performance.now() - start
        const values = initial.map((_, index) =>
          shared
            ? new Float64Array(shared[index % 4], 0, 36)[Math.floor(index / 4)]
            : records[index % 4].values[Math.floor(index / 4)],
        )
        const shardRevisions = lanes.map((lane) =>
          shared ? new Int32Array(shared[lane], 288, 1)[0] : records[lane].revision,
        )
        const revision = shardRevisions.reduce((sum, value) => sum + value, 0)

        if (
          !values.every((value, i) => value === initial[i] + Number(rounds.value) / 4) ||
          revision !== Number(rounds.value)
        ) {
          throw new Error('Result verification failed')
        }

        samples[mode].push(elapsed)

        const medians = samples.map((values) =>
          values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : 0,
        )

        rows.forEach(({ value, bar }, index) => {
          value.textContent = medians[index] ? `${medians[index].toFixed(2)} ms` : '—'
          bar.style.width = `${(medians[index] / Math.max(1, ...medians)) * 100}%`
        })
        values.forEach((value, i) => {
          const shard = shards[i % 4]
          const tile = shard.tiles[Math.floor(i / 4)]

          tile.style.setProperty('--tile-level', String(value / (Number(rounds.value) / 4)))
          tile.title = `Запись ${i + 1}: ${value}`
        })
        shards.forEach(({ grid, revision: label }, lane) => {
          label.textContent = String(shardRevisions[lane])
          grid.setAttribute(
            'aria-label',
            `Сегмент ${lane + 1}: 36 записей, обновлений каждой — ${values[lane]}`,
          )
        })
      }
    }

    report.textContent = labels.done
  } catch (error) {
    report.textContent = String(error)
  } finally {
    sharedBuffers.length = 0
    panel.dataset.running = 'false'
    shards.forEach(({ element }) => {
      element.dataset.active = 'false'
    })
    rows.forEach(({ row }) => {
      row.dataset.active = 'false'
    })
    button.disabled = size.disabled = rounds.disabled = false
  }
}

// Release the worker when the embedding page removes this example.
const observer = new globalThis.MutationObserver(() => {
  if (panel.isConnected) return
  workers.forEach((worker) => worker.terminate())
  observer.disconnect()
})

observer.observe(document.body, { childList: true, subtree: true })
