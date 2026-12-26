// Warms the page behind an internal link when the reader points at it. Where the browser has
// Speculation Rules, the page is prerendered hidden and becomes active on the click; the effects
// that must wait for the reader are deferred with whenActive() (activation.ts). Otherwise the
// HTML goes into the HTTP cache, then its entry module, stylesheets and static modulepreload
// chunks are prefetched at low priority, and the page itself does not run. Links handled in the
// page by sections.rk are skipped by prefetchTarget().

import { prefetchTarget, prerenderTarget } from './prefetch-target.ts'

/** How long the pointer rests on a link before its page is worth fetching. */
const DELAY = 120

/** The references of a page that are part of drawing it. */
const REFERENCES = [
  'script[type="module"][src]',
  'link[rel~="stylesheet"][href]',
  'link[rel~="modulepreload"][href]:not([as="script"])',
  'link[rel~="preload"][href]',
].join(',')

interface NetworkInformation {
  effectiveType?: string
  saveData?: boolean
}

const warmed = new Set<string>()
const assets = new Set<string>()

/** Whether the browser can prerender from a speculation rule and reports document.prerendering. */
const canPrerender =
  typeof HTMLScriptElement.supports === 'function' &&
  HTMLScriptElement.supports('speculationrules') &&
  typeof (document as Document & { prerendering?: boolean }).prerendering === 'boolean'

let activeRule: HTMLScriptElement | null = null
let activeUrl: string | null = null

/** Whether the reader has not asked to save data and is not on a very slow connection. */
function mayPrefetch(): boolean {
  if (navigator.onLine === false) return false

  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection

  return !connection?.saveData && !/^(?:slow-2g|2g)$/.test(connection?.effectiveType ?? '')
}

function linkFrom(target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null

  const link = target.closest('a[href]')

  return link instanceof HTMLAnchorElement ? link : null
}

function targetOf(link: HTMLAnchorElement): string | null {
  if (link.hasAttribute('download') || link.target !== '') return null

  return canPrerender
    ? prerenderTarget(link.href, location.href)
    : prefetchTarget(link.href, location.href)
}

function isWarm(url: string): boolean {
  if (canPrerender) return activeUrl === url && activeRule?.isConnected === true

  return warmed.has(url)
}

/** Replaces the previous speculation rule so that one hidden page is kept warm at a time. */
function prerenderPage(url: string) {
  const script = document.createElement('script')

  script.type = 'speculationrules'
  script.textContent = JSON.stringify({
    prerender: [{ source: 'list', urls: [url], eagerness: 'immediate' }],
  })

  const previous = activeRule

  activeRule = script
  activeUrl = url
  document.head.append(script)
  previous?.remove()
}

function crossOriginOf(element: Element): string | null {
  const value = element.getAttribute('crossorigin')

  if (value === null) return null

  return value.toLowerCase() === 'use-credentials' ? 'use-credentials' : 'anonymous'
}

function prefetchAsset(element: Element, page: URL) {
  const raw = element.getAttribute('href') ?? element.getAttribute('src')

  if (raw === null) return

  let url: URL

  try {
    url = new URL(raw, page)
  } catch {
    return
  }

  // Vite's own modules in development (/@vite/client) are not pages and need no warming.
  if (url.origin !== location.origin || url.pathname.startsWith('/@') || assets.has(url.href)) {
    return
  }

  const tag = element.localName
  const rel = element.getAttribute('rel') ?? ''
  const rels = rel.split(/\s+/)
  const isModule = tag === 'script' || rels.includes('modulepreload')
  const as =
    tag === 'script'
      ? 'script'
      : rels.includes('stylesheet')
        ? 'style'
        : rels.includes('modulepreload')
          ? 'script'
          : element.getAttribute('as')

  if (as === null || as === '') return

  const link = document.createElement('link')

  link.rel = 'prefetch'
  link.href = url.href
  link.as = as
  link.crossOrigin = crossOriginOf(element) ?? (isModule ? 'anonymous' : null)
  link.addEventListener(
    'error',
    () => {
      assets.delete(url.href)
      link.remove()
    },
    { once: true },
  )
  assets.add(url.href)
  document.head.append(link)
}

async function warmLanding(url: string) {
  const response = await fetch(url, { credentials: 'same-origin', priority: 'low' })

  if (!response.ok || !/text\/html/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('not an HTML page')
  }

  const html = await response.text()
  const page = new DOMParser().parseFromString(html, 'text/html')

  for (const element of page.querySelectorAll(REFERENCES)) {
    prefetchAsset(element, new URL(url))
  }
}

async function warmPage(url: string) {
  if (warmed.has(url)) return

  warmed.add(url)

  try {
    await warmLanding(url)
  } catch {
    // The next hover can try again, and the browser will load the page on click as usual.
    warmed.delete(url)
  }
}

function startWarm(url: string) {
  if (canPrerender) {
    prerenderPage(url)
  } else {
    void warmPage(url)
  }
}

/** Prefetches internal page links on hover and focus. Returns the function that stops listening. */
export function prefetchOnHover(): () => void {
  if (!mayPrefetch()) return () => {}

  let timer = 0
  let waiting: HTMLAnchorElement | null = null

  function cancel() {
    if (timer !== 0) clearTimeout(timer)

    timer = 0
    waiting = null
  }

  function schedule(link: HTMLAnchorElement, delay: number) {
    const url = targetOf(link)

    if (url === null) {
      if (waiting === link) cancel()

      return
    }

    if (isWarm(url)) return

    if (waiting === link && timer !== 0) return

    cancel()
    waiting = link
    timer = window.setTimeout(() => {
      timer = 0
      waiting = null
      startWarm(url)
    }, delay)
  }

  function over(event: PointerEvent) {
    if (event.pointerType === 'touch') return

    const link = linkFrom(event.target)

    if (link !== null) schedule(link, DELAY)
  }

  function out(event: PointerEvent) {
    if (waiting === null) return

    const next = event.relatedTarget

    if (!(next instanceof Node) || !waiting.contains(next)) cancel()
  }

  function focus(event: FocusEvent) {
    const link = linkFrom(event.target)

    if (link !== null) schedule(link, DELAY)
  }

  function blur(event: FocusEvent) {
    if (waiting === null) return

    const next = event.relatedTarget

    if (!(next instanceof Node) || !waiting.contains(next)) cancel()
  }

  document.addEventListener('pointerover', over)
  document.addEventListener('pointerout', out)
  document.addEventListener('focusin', focus)
  document.addEventListener('focusout', blur)

  return () => {
    cancel()
    document.removeEventListener('pointerover', over)
    document.removeEventListener('pointerout', out)
    document.removeEventListener('focusin', focus)
    document.removeEventListener('focusout', blur)
    activeRule?.remove()
    activeRule = null
    activeUrl = null
  }
}
