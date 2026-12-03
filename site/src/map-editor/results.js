import { el, list } from './dom.js'
import { ENGINE_KEYS, percentile, TRIALS } from './measure.js'

const median = (rows, get) => {
  const values = rows.map(get).sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)

  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}
const p95 = (rows, key) =>
  percentile(
    rows.flatMap((run) => run[key]),
    0.95,
  )
const milliseconds = (value) => `${value.toFixed(2)} ms`
const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`

function modeCards(t, runs, parallel) {
  return runs.map((samples, i) => {
    const name = el('h3', {}, t.modes[i])
    const card = el('section', { class: 'island-result', 'data-strategy': String(i) }, name)

    if (i === 2 && !parallel) {
      card.append(el('p', {}, t.unsupported))

      return card
    }

    if (!samples.length) {
      card.append(el('p', {}, t.none))

      return card
    }

    const metric = (label, key) => [label, milliseconds(p95(samples, key))]
    const aggregate = list([
      [t.total, milliseconds(median(samples, (run) => run.total))],
      metric(t.tickP95, 'times'),
      metric(t.simulation, 'simulation'),
      metric(t.exchange, 'exchange'),
      metric(t.ackP95, 'commandsMs'),
      metric(t.frameP95, 'frames'),
      [t.warmup, milliseconds(median(samples, (run) => run.warmup))],
      [t.startup, milliseconds(median(samples, (run) => run.initialization))],
      ...(i === 2
        ? [[t.sharedInit, milliseconds(median(samples, (run) => run.sharedInitialization))]]
        : []),
      [t.payload, kib(median(samples, (run) => run.bytes))],
      [t.executor, '4'],
      [t.threads, String(samples.at(-1).workers)],
      [t.tick, `${samples.flatMap((run) => run.times).length} ${t.observation}`],
    ])
    const details = el(
      'details',
      {},
      el('summary', {}, t.allRuns),
      el(
        'ol',
        {},
        ...samples.map((run) =>
          el(
            'li',
            {},
            `${milliseconds(run.total)} · ${t.tickP95} ${milliseconds(percentile(run.times, 0.95))}`,
          ),
        ),
      ),
    )

    card.append(aggregate, details)

    return card
  })
}

function comparisonTable(t, { rook, javascript }, parallel) {
  const relative = new Intl.NumberFormat(t.locale, { style: 'percent', maximumFractionDigits: 1 })
  const cells = (samples) => {
    if (!samples.length) return [t.none]

    const time = median(samples, (run) => run.total)

    return [milliseconds(time), el('small', {}, `p95 ${milliseconds(p95(samples, 'times'))}`)]
  }
  const rows = t.modes.map((mode, i) => {
    const rookSamples = rook[i]
    const jsSamples = javascript[i]
    const available = i !== 2 || parallel
    let difference = t.none

    if (rookSamples.length === TRIALS && jsSamples.length === TRIALS) {
      const elapsed = median(rookSamples, (run) => run.total)
      const baseline = median(jsSamples, (run) => run.total)
      const delta = elapsed / baseline - 1

      if (baseline > 0) {
        difference =
          Math.abs(delta) < 0.001
            ? t.timingTie
            : t.timingDelta(relative.format(Math.abs(delta)), delta < 0)
      }
    }

    return el(
      'tr',
      { 'data-strategy': String(i) },
      el('th', { scope: 'row' }, mode),
      ...(available
        ? [
            el('td', {}, ...cells(rookSamples)),
            el('td', {}, ...cells(jsSamples)),
            el('td', { class: 'island-timing-delta' }, difference),
          ]
        : [el('td', { colSpan: 3 }, t.unsupported)]),
    )
  })

  return el(
    'table',
    { class: 'island-timing' },
    el('caption', {}, t.runtimeComparison),
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        ...[t.mode, t.rook, t.jsName, t.runtimeDelta].map((title) =>
          el('th', { scope: 'col' }, title),
        ),
      ),
    ),
    el('tbody', {}, ...rows),
  )
}

export function drawResults(host, t, dataset, parallel) {
  const runs = dataset?.runs ?? Object.fromEntries(ENGINE_KEYS.map((key) => [key, [[], [], []]]))
  const opened = new Set(
    [...host.querySelectorAll('details[data-engine][open]')].map((node) => node.dataset.engine),
  )

  host.replaceChildren(
    comparisonTable(t, runs, parallel),
    ...ENGINE_KEYS.filter((key) => runs[key].some((samples) => samples.length)).map((key) =>
      el(
        'details',
        { 'data-engine': key, open: opened.has(key) },
        el('summary', {}, t.engineDetails(key === 'rook' ? t.rook : t.jsName)),
        el('div', { class: 'island-run-cards' }, ...modeCards(t, runs[key], parallel)),
      ),
    ),
  )
  if (dataset?.digest) {
    host.append(
      el(
        'p',
        { class: 'island-canonical' },
        `${t.canonical} ${dataset.digest} · ${kib(dataset.canonicalBytes)} · ${t.qualities[dataset.quality]}`,
      ),
    )
  }
}

export function telemetry() {
  const frames = []
  const ticks = []
  const acks = []
  let lastFrame = 0

  function add(list, ms) {
    list.push(ms)
    if (list.length > 180) list.shift()
  }

  return {
    resume() {
      lastFrame = 0
      ticks.length = 0
    },
    frame(now) {
      if (lastFrame) add(frames, now - lastFrame)
      lastFrame = now
    },
    tick(now) {
      ticks.push(now)
      while (ticks[0] < now - 1000) ticks.shift()
    },
    ack(elapsed) {
      add(acks, elapsed)
    },
    hz(now) {
      while (ticks[0] < now - 1000) ticks.shift()

      return ticks.length
    },
    describe(t) {
      return [
        [t.frameP95, frames],
        [t.ackP95, acks],
      ]
        .map(
          ([label, values]) =>
            `${label} ${values.length ? milliseconds(percentile(values, 0.95)) : t.none} (${values.length})`,
        )
        .join(' · ')
    },
  }
}
