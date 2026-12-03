import { highlight } from '../highlight.rk'
import { button, el, list } from './dom.js'
import './source-comparison.css'

const rookEntry = '/examples/map-editor.rk'
const jsEntry = '/examples/js/map-editor/map-editor.js'
const jsShared = '/examples/js/map-editor/shared.js'

function excerpt(source, start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)

  return from < 0 || to < 0 ? '' : source.slice(from, to).trimEnd()
}

function example(title, path, source, language) {
  return el(
    'div',
    {},
    el('h3', {}, title),
    el('p', { class: 'island-excerpt-file' }, path.slice(1)),
    el('pre', { tabIndex: 0 }, el('code', {}, highlight(source, language))),
  )
}

export async function sourceComparison(host, t, rookFiles, jsFiles, signal) {
  const groups = await Promise.all(
    [rookFiles, jsFiles].map(async (files) => {
      const pairs = await Promise.all(
        Object.entries(files).map(async ([name, read]) => [name, await read()]),
      )

      return new Map(pairs)
    }),
  )

  if (signal.aborted) return

  const [rook, js] = groups
  const lines = (files) =>
    [...files.values()].reduce(
      (total, source) => total + source.split('\n').filter((line) => line.trim()).length,
      0,
    )
  const number = new Intl.NumberFormat(t.locale)
  const percent = new Intl.NumberFormat(t.locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  })
  const a = lines(rook)
  const b = lines(js)
  const topics = [
    {
      text: t.workersComparison,
      rook: excerpt(rook.get(rookEntry), '    const requests', '    const sharing'),
      js: excerpt(js.get(jsEntry), 'function endpoint', '// Each engine'),
      jsFile: jsEntry,
    },
    {
      text: t.memoryComparison,
      rook: excerpt(rook.get(rookEntry), 'struct SharedRegion', 'interface Reply'),
      js: js.get(jsShared),
      jsFile: jsShared,
    },
  ]

  host.replaceChildren(
    list([
      [t.rook, t.sourceLines(number.format(a), a)],
      [t.jsName, t.sourceLines(number.format(b), b)],
      [t.sourceDelta, percent.format(a / b - 1)],
    ]),
    el('p', {}, t.sourceScope),
    ...topics.map(({ text, rook: a, js: b, jsFile }) => {
      const detail = el('details', {}, el('summary', {}, text.title), el('p', {}, text.description))

      if (a && b)
        detail.append(
          el(
            'div',
            { class: 'island-excerpts' },
            example(t.rook, rookEntry, a.replace(/^ {4}/gm, ''), 'rook'),
            example(t.jsName, jsFile, b, 'js'),
          ),
        )

      return detail
    }),
  )
}

export function sourceComparisonPanel(t, onBenchmark) {
  const body = el('div', { class: 'island-source-comparison-body' })

  return {
    body,
    node: el(
      'section',
      { class: 'island-source-comparison' },
      el(
        'header',
        {},
        el('h2', {}, t.implementationComparison),
        button(t.benchmark, { onclick: onBenchmark }),
      ),
      body,
    ),
  }
}
