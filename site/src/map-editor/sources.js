import { highlightCss } from '../highlight-css.rk'
import { highlight } from '../highlight.rk'
import { button, choose, el } from './dom.js'
import { sourceComparison, sourceComparisonPanel } from './source-comparison.js'

const rookFiles = import.meta.glob(['/examples/map-editor.rk', '/examples/map-editor/*.rk'], {
  query: '?raw',
  import: 'default',
})
const jsFiles = import.meta.glob('/examples/js/map-editor/*.js', {
  query: '?raw',
  import: 'default',
})
const shared = import.meta.glob(['/src/map-editor/*.js', '/src/map-editor/*.css'], {
  query: '?raw',
  import: 'default',
})
const locals = import.meta.glob(
  ['/examples/ru/map-editor.rk', '/examples/ru/js/map-editor/map-editor.js'],
  { query: '?raw', import: 'default' },
)

export async function showSource(host, language, russian, t, run, onBenchmark, signal) {
  const runtime = language === 'rook' ? rookFiles : jsFiles
  const entry =
    language === 'rook' ? '/examples/map-editor.rk' : '/examples/js/map-editor/map-editor.js'
  const translation = russian
    ? language === 'rook'
      ? '/examples/ru/map-editor.rk'
      : '/examples/ru/js/map-editor/map-editor.js'
    : null
  const files = [
    entry,
    ...Object.keys(runtime).filter((path) => path !== entry),
    ...(language === 'rook'
      ? ['/examples/js/map-editor/world.js', '/examples/js/map-editor/navigation.js']
      : []),
    ...(translation ? [translation] : []),
    ...Object.keys(shared).filter((path) => !path.endsWith(russian ? '/en.js' : '/ru.js')),
  ]
  const code = el('code')
  const comparison = sourceComparisonPanel(t, onBenchmark)
  const select = choose(
    t.file,
    files.map((path) => [path, path.slice(1)]),
    files[0],
  )
  const copy = button(t.copy, { disabled: true })
  const start = button(t.switchEngine)
  const scroll = el('pre', { tabIndex: 0 }, code)
  const readers = { ...runtime, ...jsFiles, ...shared, ...locals }
  let loaded

  async function load() {
    const file = select.input.value

    loaded = ''
    code.textContent = t.loading
    copy.disabled = true
    try {
      const content = await readers[file]()

      if (select.input.value !== file || signal.aborted) return

      const tokens = file.endsWith('.css')
        ? highlightCss(content)
        : highlight(content, file.endsWith('.rk') ? 'rook' : 'js')

      code.replaceChildren(tokens)
      loaded = content
      scroll.scrollTop = 0
      copy.textContent = t.copy
      copy.disabled = false
    } catch {
      if (select.input.value === file && !signal.aborted) code.textContent = t.sourceError
    }
  }

  select.input.addEventListener('change', load, { signal })
  copy.addEventListener(
    'click',
    async () => {
      try {
        await navigator.clipboard.writeText(loaded)
        copy.textContent = t.copied
      } catch {
        globalThis.getSelection()?.selectAllChildren(code)
      }
    },
    { signal },
  )
  start.addEventListener('click', run, { signal })
  host.replaceChildren(
    comparison.node,
    el('div', { class: 'island-source-toolbar' }, select.node, copy, start),
    scroll,
  )
  await Promise.all([
    load(),
    sourceComparison(comparison.body, t, rookFiles, jsFiles, signal).catch(() => {
      if (!signal.aborted) comparison.body.textContent = t.sourceError
    }),
  ])
}
