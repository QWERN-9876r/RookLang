import { button, el } from './dom.js'

export function sourceTabs(ui, t, russian, blocked, resume, start, signal) {
  let current = 'map'
  let sourceLife
  const on = (node, type, fn) => node.addEventListener(type, fn, { signal })

  function show(next) {
    if (blocked()) return
    sourceLife?.abort()
    sourceLife = new AbortController()

    const local = sourceLife.signal

    current = next
    ui.map.hidden = next !== 'map'
    ui.code.hidden = next === 'map'
    ui.tabs.forEach((item, i) => {
      const active = ui.ids[i] === next

      item.tabIndex = active ? 0 : -1
      item.setAttribute('aria-selected', String(active))
    })
    if (next === 'map') {
      resume()

      return
    }

    ui.code.setAttribute('aria-labelledby', 'island-tab-' + next)
    ui.code.replaceChildren(el('p', {}, t.loading))
    import('./sources.js')
      .then(({ showSource }) => {
        if (!local.aborted)
          return showSource(
            ui.code,
            next,
            russian,
            t,
            () => {
              show('map')
              start(next)
            },
            () => {
              show('map')
              ui.benchmark.open = true
              ui.benchmark.querySelector('summary').focus()
            },
            local,
          )
      })
      .catch(() => {
        if (!local.aborted)
          ui.code.replaceChildren(
            el('p', {}, t.sourceError),
            button(t.retry, { onclick: () => show(next) }),
          )
      })
  }

  ui.tabs.forEach((item, i) => {
    on(item, 'click', () => show(ui.ids[i]))
    on(item, 'keydown', (event) => {
      const ends = { Home: 0, End: ui.tabs.length - 1 }
      const offset = { ArrowLeft: -1, ArrowRight: 1 }

      if (!(event.key in ends) && !(event.key in offset)) return
      event.preventDefault()

      const index = ends[event.key] ?? (i + offset[event.key] + ui.tabs.length) % ui.tabs.length

      show(ui.ids[index])
      ui.tabs[index].focus()
    })
  })

  return { current: () => current, close: () => sourceLife?.abort() }
}
