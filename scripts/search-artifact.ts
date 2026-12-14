import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LANGUAGES, pageOf, pagePath, ROBOTS, SITE, sitemap } from '../site/seo.ts'
import type { Tab } from './chrome.ts'
import { inspectSearchHtml, type SearchHtml } from './search-html.ts'

export const SEARCH_MANIFEST = 'search-manifest.json'
export type SearchManifest = Record<string, string>

const base = new URL(SITE)
const locationOf = (url: string) => new URL(url).pathname.slice(base.pathname.length)

export function blocksSearch(value: string): boolean {
  // The value of max-image-preview only controls images. It is not a standalone none rule.
  const textRules = value.replace(/\bmax-image-preview\s*:\s*none\b/gi, '')

  return /(?:^|[:,\s])(?:none|noindex|nosnippet|max-snippet\s*:\s*0)(?:$|[,\s])/i.test(textRules)
}

export function searchContentDigest(page: SearchHtml): string {
  const significant = [
    page.language,
    page.title,
    page.description,
    page.heading,
    page.text,
    page.links,
    page.structured,
  ]

  return createHash('sha256').update(JSON.stringify(significant)).digest('hex')
}

/** Validation shared by the build and the published site probe. */
export function checkSearchHtml(page: SearchHtml): void {
  const { url, title, description, language } = page
  const expected = pageOf(`${locationOf(url)}index.html`)

  if (page.canonical.length !== 1 || page.canonical[0] !== url)
    throw new Error(`${url}: expected one absolute canonical to this page`)
  if (language !== expected.language || !title || !description || !page.heading || !page.text)
    throw new Error(
      `${url}: expected the page language, title, description, heading and written content`,
    )
  if (page.robots.some(blocksSearch))
    throw new Error(`${url}: indexing or snippet display is disabled`)
  if (page.openGraph.join('\n') !== [url, title, description].join('\n'))
    throw new Error(`${url}: Open Graph does not match the page`)

  for (const json of page.structured) {
    try {
      JSON.parse(json)
    } catch (error) {
      throw new Error(`${url}: invalid JSON-LD`, { cause: error })
    }
  }

  const equivalents = new Map(
    [...LANGUAGES, 'x-default'].map((alternate) => [
      alternate,
      SITE +
        pagePath({ ...expected, language: alternate === 'x-default' ? LANGUAGES[0]! : alternate }),
    ]),
  )

  if (
    page.alternates.length !== equivalents.size ||
    new Map(page.alternates).size !== equivalents.size ||
    page.alternates.some(([code, href]) => !code || equivalents.get(code) !== href)
  )
    throw new Error(`${url}: incorrect language alternates`)
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

/** Checks the complete set of HTML, followed by the links between the checked resources. */
export async function verifySearchArtifact(
  tab: Tab,
  directory: string,
  pages: string[],
): Promise<void> {
  const read = (file: string) => readFileSync(join(directory, file), 'utf8')
  const files = pages.flatMap((page) => LANGUAGES.map((language) => pagePath({ language, page })))
  const documents = new Map<string, SearchHtml>()
  const titles = new Set<string>()
  const descriptions = new Set<string>()

  if (read('sitemap.xml') !== sitemap(pages) || read('robots.txt') !== ROBOTS)
    throw new Error('The sitemap and robots.txt must agree with the canonical page list')

  for (let offset = 0; offset < files.length; offset += 8) {
    const batch = files.slice(offset, offset + 8).map((path) => ({
      url: SITE + path,
      html: read(`${path}index.html`),
    }))

    for (const page of await inspectSearchHtml(tab, batch)) {
      checkSearchHtml(page)
      if (titles.has(page.title) || descriptions.has(page.description))
        throw new Error(`${page.url}: duplicate title or description`)

      titles.add(page.title)
      descriptions.add(page.description)
      documents.set(page.url, page)
    }
  }

  for (const page of documents.values()) {
    for (const [, alternate] of page.alternates) {
      if (!alternate || !documents.has(alternate))
        throw new Error(`${page.url}: missing alternate ${alternate}`)
    }

    for (const href of page.links) {
      const target = new URL(href)

      if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) continue

      const path = locationOf(href)
      const file = target.pathname.endsWith('/') ? `${path}index.html` : path

      if (!isFile(join(directory, decodeURIComponent(file)))) {
        throw new Error(`${page.url}: missing link target ${href}`)
      }

      const fragment = target.hash.slice(1)

      if (fragment && /^(?:ru\/)?reference\//.test(path)) {
        const document = documents.get(target.origin + target.pathname)

        if (document && !document.anchors.includes(decodeURIComponent(fragment)))
          throw new Error(`${page.url}: missing reference anchor ${href}`)
      }
    }
  }

  const manifest = Object.fromEntries(
    [...documents].map(([url, page]) => [url, searchContentDigest(page)]),
  )

  writeFileSync(join(directory, SEARCH_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`[search] Verified ${documents.size} pages, language alternates and internal links`)
}
