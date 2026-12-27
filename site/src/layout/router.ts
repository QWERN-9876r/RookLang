import { $$owned } from 'rooklang/runtime'
import heads from 'virtual:page-heads'
import { withViewTransition } from './transition.ts'
import { syncSectionSearchHead } from '../search/section-head.ts'

interface PageModule {
  render: () => void
}

const pages = import.meta.glob<PageModule>('../{en,ru}/{home,docs,examples,roadmap,playground}.rk')
const modules = new Map<string, Promise<PageModule>>()
const tags = [
  'title',
  'meta[name=description]',
  'meta[property^="og:"]',
  'meta[name^="twitter:"]',
  'link[rel=canonical]',
  'link[rel=alternate]',
  'link[rel=describedby]',
  'link[rel=apple-touch-icon]',
  'script[type="application/ld+json"]',
].join(',')

let base: URL
let current: string
let navigated = false
let dispose: (() => void) | undefined
let pending: AbortController | undefined
let referenceStyle: HTMLLinkElement | undefined

export function isInitialPage(): boolean {
  return !navigated
}

function route(url: URL) {
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null

  const path = url.pathname.slice(base.pathname.length).replace(/index\.html$/, '')
  const language = path.startsWith('ru/') ? 'ru' : 'en'
  const local = language === 'ru' ? path.slice(3) : path
  const [name, section, extra] = local.split('/')
  const page = name || 'home'
  const key = (language === 'ru' ? 'ru/' : '') + (name ? name + '/' : '')

  if (name === 'reference' && local.endsWith('/') && !local.includes('.'))
    return { key: path, language, reference: true }

  const load = pages[`../${language}/${page}.rk`]

  if (
    !load ||
    (section && page !== 'docs' && page !== 'examples') ||
    extra ||
    (!path.endsWith('/') && path !== '')
  )
    return null

  return { key, language, load: () => loadPage(key, load), section }
}

// A click can arrive while an idle import is still in flight. Both use the same promise.
function loadPage(key: string, load: () => Promise<PageModule>): Promise<PageModule> {
  const pending = modules.get(key)

  if (pending) return pending

  const module = load().catch((error) => {
    modules.delete(key)
    throw error
  })

  modules.set(key, module)

  return module
}

/** Import the entry without rendering it. All sections of a page share one entry. */
export function prefetchModule(href: string): Promise<PageModule> | undefined {
  return route(new URL(href))?.load?.()
}

function setHead(head: HTMLElement, url: URL) {
  for (const node of document.head.querySelectorAll(tags)) node.remove()
  for (const node of head.querySelectorAll(tags)) {
    if (node instanceof HTMLLinkElement) node.href = new URL(node.getAttribute('href')!, url).href
    document.head.append(node)
  }
}

function setStyles(reference: boolean) {
  if (referenceStyle) referenceStyle.media = reference ? 'all' : 'not all'
  for (const sheet of document.styleSheets) {
    if (sheet.ownerNode !== referenceStyle) sheet.disabled = reference
  }
}

async function loadReference(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { signal })

  if (!response.ok) throw new Error('could not load the reference')

  const page = new DOMParser().parseFromString(await response.text(), 'text/html')

  if (!referenceStyle) {
    const link = document.createElement('link')

    link.rel = 'stylesheet'
    link.href = new URL('reference/style.css', base).href
    link.media = 'not all'
    referenceStyle = link
    await new Promise<void>((resolve, reject) => {
      link.onload = () => resolve()
      link.onerror = () => reject(new Error('could not load the reference stylesheet'))
      document.head.append(link)
    })
  }

  return page
}

let headerEnd: Text | undefined
let disposeHeader: (() => void) | undefined

// The header and its drawer have a lifetime independent of the page below them.
export function showPage(create: () => Node, content: Node) {
  if (!headerEnd) {
    const [header, stop] = $$owned(create)

    disposeHeader = stop
    headerEnd = document.createTextNode('')
    document.body.replaceChildren(header, headerEnd)
  }

  while (headerEnd.nextSibling) headerEnd.nextSibling.remove()
  document.body.append(content)
}

async function navigate(url: URL, push: boolean) {
  const target = route(url)

  if (!target) return

  pending?.abort()

  const controller = new AbortController()

  pending = controller

  try {
    const page = target.load ? await target.load() : await loadReference(url, controller.signal)

    if (controller.signal.aborted) return

    withViewTransition(() => {
      if (controller.signal.aborted) return

      dispose?.()
      dispose = undefined
      if (push) history.pushState(null, '', url)
      current = target.key
      navigated = true
      document.documentElement.lang = target.language
      setStyles(!target.load)
      if (page instanceof Document) {
        disposeHeader?.()
        disposeHeader = undefined
        headerEnd = undefined
        setHead(page.head, url)
        document.body.replaceChildren(...page.body.childNodes)
      } else {
        const data = heads[target.key]!
        const template = new DOMParser().parseFromString(
          data.head + (data.intro ?? ''),
          'text/html',
        )

        setHead(template.head, new URL(target.key, base))
        if (data.intro) {
          document.getElementById('playground-intro')?.remove()
          document.body.append(...template.body.childNodes)
        }

        dispose = $$owned(page.render)[1]
        if (target.section) queueMicrotask(syncSectionSearchHead)
      }

      window.scrollTo(0, 0)
      if (url.hash && !url.hash.includes('=')) {
        document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView()
      }

      pending = undefined
    })
  } catch (error) {
    if (controller.signal.aborted) return

    pending = undefined
    console.error('could not open the page:', error)
    location.assign(url)
  }
}

function click(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  )
    return

  const link = event.target instanceof Element ? event.target.closest('a[href]') : null

  if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download')) return

  const url = new URL(link.href)

  if (link.hreflang && current.endsWith('playground/')) url.hash = location.hash

  const target = route(url)

  if (!target || (url.pathname === location.pathname && url.hash && !url.hash.includes('='))) return

  event.preventDefault()
  if (url.href !== location.href) void navigate(url, true)
}

function start(root: URL) {
  base = root
  current = route(new URL(location.href))!.key
  window.addEventListener('click', click)
  window.addEventListener('popstate', () => {
    const url = new URL(location.href)
    const target = route(url)

    pending?.abort()
    if (!target || (target.key === current && !target.load)) return
    if (target.key === current && /(?:docs|examples)\/$/.test(current)) return

    void navigate(url, false)
  })
}

/** Each HTML entry starts the app once. Subsequent imports only supply their render function. */
export function startPage(render: () => void, root: () => string) {
  if (base) return

  dispose = $$owned(render)[1]
  start(new URL(root(), location.href))
}

export function startReference() {
  referenceStyle = document.querySelector<HTMLLinkElement>('link[rel=stylesheet]')!

  const root = new URL('../', referenceStyle.href)

  referenceStyle.href = new URL('reference/style.css', root).href
  start(root)
  setStyles(true)
}
