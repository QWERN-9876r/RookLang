import { button, el } from './dom.js'
import { retryLoad } from './retry.js'

export function attachMapEditor(host, russian) {
  // Keep the loading placeholder in the static page and start WebGL only for visitors.
  if (globalThis[Symbol.for('rook.site.prerender')]) return () => {}

  const life = new AbortController()
  const { signal } = life
  const loading = host.querySelector('[data-island-loading]')
  const reloadKey = `rook.island.reload:${globalThis.location.pathname}`
  let stop

  function reloadOnce() {
    // A genuine module fetch failure can be cached in the browser's module map.
    try {
      if (globalThis.sessionStorage.getItem(reloadKey)) return false
      globalThis.sessionStorage.setItem(reloadKey, '1')
    } catch {
      return false
    }

    globalThis.location.reload()

    return true
  }

  void retryLoad(async () => {
    if (!host.contains(loading)) host.replaceChildren(loading)

    const [{ mountIsland }, { default: messages }] = await Promise.all([
      import('./app.js'),
      russian ? import('./ru.js') : import('./en.js'),
    ])

    if (!signal.aborted) stop = mountIsland(host, messages, russian)
  }, signal).then(
    () => {
      if (signal.aborted) return
      host.removeAttribute('aria-busy')
      try {
        globalThis.sessionStorage.removeItem(reloadKey)
      } catch {
        // Loading also works when storage is disabled.
      }
    },
    () => {
      if (signal.aborted || reloadOnce()) return
      host.removeAttribute('aria-busy')

      const label = russian
        ? 'Не удалось загрузить редактор острова.'
        : 'The island editor could not load.'
      const retry = button(russian ? 'Повторить' : 'Retry', {
        onclick: () => globalThis.location.reload(),
      })

      loading.replaceChildren(el('span', {}, label), retry)
      host.replaceChildren(loading)
    },
  )

  return () => {
    life.abort()
    stop?.()
  }
}
