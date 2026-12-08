import type { Tab } from './chrome.ts'

/** Reads the response HTML in an inert document, as a crawler without JavaScript would see it. */
const INSPECT = String.raw`(html, url) => {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const head = parsed.head
  const main = parsed.querySelector('main')
  const heading = main?.querySelector('h1')?.textContent?.trim() ?? ''
  const normalize = (value) => value.replace(/\s+/g, ' ').trim()
  const address = (node) => new URL(node.getAttribute('href'), url).href
  const meta = (selector) => head.querySelector(selector)?.getAttribute('content') ?? ''
  const links = [
    ...parsed.querySelectorAll('a[href], link[rel="describedby"], link[type="text/markdown"]'),
  ].map(address)
  const alternates = [...head.querySelectorAll('link[rel="alternate"][hreflang]')].map(
    (node) => [node.getAttribute('hreflang'), node.getAttribute('href')],
  )

  // Scene frames and live output vary between builds. Keep the written explanation and code.
  main
    ?.querySelectorAll('[data-stage], [data-example-result], nav, script, style, noscript')
    .forEach((node) => node.remove())

  return {
    url,
    title: head.querySelector('title')?.textContent?.trim() ?? '',
    description: meta('meta[name="description"]'),
    language: parsed.documentElement.lang,
    canonical: [...head.querySelectorAll('link[rel="canonical"]')].map((node) => node.getAttribute('href')),
    robots: [
      ...head.querySelectorAll(
        'meta[name="robots"], meta[name="googlebot"], meta[name="bingbot"], meta[name="yandex"]',
      ),
    ].map((node) => node.getAttribute('content') ?? ''),
    openGraph: [
      meta('meta[property="og:url"]'),
      meta('meta[property="og:title"]'),
      meta('meta[property="og:description"]'),
    ],
    structured: [...head.querySelectorAll('script[type="application/ld+json"]')]
      .map((node) => node.textContent?.trim() ?? ''),
    alternates,
    heading,
    text: normalize(main?.textContent ?? ''),
    links: [...new Set(links)].sort(),
    anchors: [...parsed.querySelectorAll('[id]')].map((node) => node.id),
  }
}`

export interface SearchHtml {
  url: string
  title: string
  description: string
  language: string
  canonical: Array<string | null>
  robots: string[]
  openGraph: string[]
  structured: string[]
  alternates: Array<[string | null, string | null]>
  heading: string
  text: string
  links: string[]
  anchors: string[]
}

export async function inspectSearchHtml(
  tab: Tab,
  files: ReadonlyArray<{ url: string; html: string }>,
): Promise<SearchHtml[]> {
  const result = await tab.evaluate<SearchHtml[]>(
    `${JSON.stringify(files)}.map(({ html, url }) => (${INSPECT})(html, url))`,
  )

  if (!Array.isArray(result) || result.length !== files.length)
    throw new Error('Chrome could not read the HTML for the search checks')

  return result
}
