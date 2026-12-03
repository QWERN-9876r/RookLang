import { button, choose, el } from './dom.js'

export const TOOLS = ['select', 'raise', 'lower', 'water', 'forest', 'road', 'bridge', 'building']
export const QUALITY = [
  { antialias: false, shadows: false, ambient: false },
  { antialias: true, shadows: false, ambient: true },
  { antialias: true, shadows: true, ambient: true },
]

export function panel(t, root) {
  const ids = ['map', 'rook', 'javascript']
  const tabs = ids.map((id, i) =>
    button(t[id], {
      id: 'island-tab-' + id,
      role: 'tab',
      'aria-controls': i === 0 ? 'island-panel-map' : 'island-panel-source',
      'aria-selected': String(i === 0),
      tabIndex: i === 0 ? 0 : -1,
    }),
  )
  const regions = button(t.regions, { 'aria-pressed': 'false' })
  const reset = button(t.reset)
  const tabBar = el('div', { class: 'island-nav', role: 'tablist', 'aria-label': t.title }, ...tabs)
  const head = el(
    'div',
    { class: 'island-head' },
    tabBar,
    el('div', { class: 'island-utility' }, regions, reset),
  )
  const tools = t.tool.map((name, i) =>
    el(
      'button',
      { type: 'button', 'aria-pressed': String(i === 0) },
      el(
        'span',
        { 'aria-hidden': 'true', class: 'island-glyph' },
        ['↖', '▴', '▾', '≋', '♠', '╱', '═', '⌂'][i],
      ),
      name,
    ),
  )
  const brush = choose(
    t.brush,
    [0, 1, 2, 4, 8].map((n) => [n, String(n)]),
    1,
  )
  const construction = choose(
    t.chooseBuilding,
    t.names.map((name, i) => [i, name]),
    0,
  )
  const toolbar = el(
    'aside',
    { class: 'island-tools', 'aria-label': t.tools },
    el('div', { class: 'island-tool-list' }, ...tools),
    brush.node,
    construction.node,
  )
  const selection = el('div', { class: 'island-selection' })
  const close = button('×', { 'aria-label': t.close, class: 'island-close' })
  const inspector = el(
    'aside',
    { class: 'island-inspect', 'aria-label': t.inspector },
    el('div', { class: 'island-inspect-head' }, el('h2', {}, t.inspector), close),
    selection,
  )
  const camera = {
    zoomIn: button('+', { 'aria-label': t.zoomIn, title: t.zoomIn }),
    zoomOut: button('−', { 'aria-label': t.zoomOut, title: t.zoomOut }),
    frame: button('⌖', { 'aria-label': t.resetView, title: t.resetView }),
  }
  const zoom = el('div', { class: 'island-camera' }, camera.zoomIn, camera.zoomOut, camera.frame)
  const message = el('div', { class: 'island-map-message', role: 'status' })
  const task = el(
    'div',
    { class: 'island-task' },
    el('span', { class: 'island-spinner', 'aria-hidden': 'true' }),
    el('span', {}, t.loading),
  )
  const diagnostics = el('div', { class: 'island-diagnostics', hidden: true })
  const viewport = el(
    'div',
    {
      class: 'island-viewport',
      tabIndex: 0,
      'aria-label': t.title,
      'aria-describedby': 'island-help',
    },
    zoom,
    diagnostics,
    task,
    message,
  )
  const stage = el('div', { class: 'island-stage' }, toolbar, viewport, inspector)
  const play = button(t.pause, { class: 'island-play' })
  const speed = choose(
    t.speed,
    [
      [1, '1×'],
      [2, '2×'],
    ],
    1,
  )
  const size = choose(
    t.size,
    [128, 256].map((n) => [n, `${n} × ${n}`]),
    128,
  )
  const population = choose(
    t.population,
    [256, 1024, 4096].map((n) => [n, String(n)]),
    256,
  )
  const quality = choose(
    t.quality,
    t.qualities.map((name, i) => [i, name]),
    2,
  )
  const counts = el('output', { class: 'island-counts', 'aria-live': 'off' })
  const controls = el(
    'div',
    { class: 'island-controls', 'aria-label': t.settings },
    play,
    speed.node,
    size.node,
    population.node,
    quality.node,
    counts,
  )
  const run = button(t.compare, { class: 'island-run' })
  const runState = el('output', { role: 'status' })
  const live = el('p', { class: 'island-live' })
  const results = el('div', { class: 'island-results' })
  const benchmark = el(
    'details',
    { class: 'island-benchmark' },
    el('summary', {}, t.benchmark),
    el('div', { class: 'island-runbar' }, run, el('span', {}, t.parameters), runState),
    live,
    results,
    el('p', {}, t.method),
  )
  const warning = el('p', { class: 'island-warning', role: 'status', hidden: true })
  const map = el(
    'section',
    {
      class: 'island-map-panel',
      id: 'island-panel-map',
      role: 'tabpanel',
      'aria-labelledby': tabs[0].id,
    },
    stage,
    controls,
    warning,
    benchmark,
    el('p', { id: 'island-help', class: 'island-help' }, t.mapHint),
  )
  const code = el('section', {
    class: 'island-sources',
    id: 'island-panel-source',
    role: 'tabpanel',
    hidden: true,
  })

  zoom.addEventListener('pointerdown', (event) => event.stopPropagation())
  zoom.addEventListener('wheel', (event) => event.stopPropagation())
  construction.node.hidden = true
  brush.node.hidden = true
  root.replaceChildren(head, map, code)

  return {
    tabs,
    ids,
    regions,
    reset,
    map,
    code,
    viewport,
    selection,
    inspector,
    close,
    diagnostics,
    camera,
    tools,
    brush,
    construction,
    play,
    speed,
    size,
    population,
    quality,
    counts,
    task,
    message,
    warning,
    run,
    runState,
    benchmark,
    results,
    live,
  }
}

export function setTool(ui, name) {
  ui.tools.forEach((button, i) => button.setAttribute('aria-pressed', String(TOOLS[i] === name)))
  ui.brush.node.hidden = !['raise', 'lower', 'water', 'forest', 'road'].includes(name)
  ui.construction.node.hidden = name !== 'building'
}
