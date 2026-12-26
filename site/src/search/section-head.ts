import { sectionDescription, sectionSearchData } from '../../section-search-data.ts'

/** The index has its own title and search tags. Restore them when Back returns to the map. */
export function rememberIndexHead(): () => void {
  const title = document.title
  const tags = document.head.querySelectorAll(
    'link[rel="canonical"], link[hreflang], meta[name="description"], meta[property^="og:"]',
  )
  const values = Array.from(tags, (tag) => {
    const name = tag.localName === 'link' ? 'href' : 'content'

    return { tag, name, value: tag.getAttribute(name) }
  })

  return () => {
    document.title = title
    for (const { tag, name, value } of values) {
      if (value !== null) tag.setAttribute(name, value)
    }

    document.head.querySelector('script[type="application/ld+json"]')?.remove()
  }
}

/** Keeps the head of the interactive guide in sync when a link changes the current section. */
export function syncSectionSearchHead(): void {
  const article = document.querySelector<HTMLElement>('article[data-section]:not([hidden])')
  const summary = article?.querySelector('p') ?? document.querySelector('[data-example-summary]')
  const description = sectionDescription(article?.dataset.description || summary?.textContent || '')
  const [, parent, id] = /\/(docs|examples)\/([^/]+)\/$/.exec(location.pathname) ?? []
  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')

  if (!parent || !id || !canonical || !description) return

  const sectionUrl = (link: HTMLLinkElement) => {
    const url = new URL(link.href)
    const root = url.pathname.endsWith(`/${parent}/`) ? url : new URL('../', url)

    return new URL(`${id}/`, root).href
  }

  canonical.href = sectionUrl(canonical)
  for (const alternate of document.head.querySelectorAll<HTMLLinkElement>('link[hreflang]')) {
    alternate.href = sectionUrl(alternate)
  }

  for (const [selector, content] of [
    ['name="description"', description],
    ['property="og:description"', description],
    ['property="og:title"', document.title],
    ['property="og:type"', 'article'],
    ['property="og:url"', canonical.href],
  ] as const) {
    document.head.querySelector(`meta[${selector}]`)?.setAttribute('content', content)
  }

  const existing = document.head.querySelector('script[type="application/ld+json"]')
  const script = existing ?? document.createElement('script')

  script.setAttribute('type', 'application/ld+json')
  script.textContent = JSON.stringify(
    sectionSearchData(
      document.documentElement.lang,
      parent,
      new URL('../../', canonical.href).href,
      canonical.href,
      document.title,
      description,
    ),
  )

  if (!existing) document.head.append(script)
}
