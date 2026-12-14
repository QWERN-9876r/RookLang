import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { LANGUAGES, pagePath, ROBOTS, SITE } from '../site/seo.ts'
import { openTab } from './chrome.ts'
import { indexNowKeyPath, notifyIndexNow } from './indexnow.ts'
import {
  blocksSearch,
  checkSearchHtml,
  searchContentDigest,
  SEARCH_MANIFEST,
  type SearchManifest,
} from './search-artifact.ts'
import { inspectSearchHtml } from './search-html.ts'

const published = new URL(SITE)
const formerGuide = 'https://qwern-9876r.github.io/RookLang/docs/goroutines/'
const priority = [
  '',
  'docs/goroutines',
  'examples',
  'examples/shared-progress',
  'reference/language/concurrency',
  'playground',
]

function response(url: string | URL, release = ''): Promise<Response> {
  const target = new URL(url, SITE)

  if (release) target.searchParams.set('rook-release', release)

  return fetch(target, {
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  })
}

async function fetchPage(url: string, release: string): Promise<string> {
  const result = await response(url, release)

  if (result.status !== 200) throw new Error(`${url}: expected HTTP 200, got ${result.status}`)
  if (blocksSearch(result.headers.get('x-robots-tag') ?? ''))
    throw new Error(`${url}: X-Robots-Tag restricts search visibility`)

  return result.text()
}

function readManifest(source: string): SearchManifest {
  const parsed: unknown = JSON.parse(source)

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Invalid search manifest')

  for (const [url, hash] of Object.entries(parsed)) {
    const item = new URL(url)

    if (
      item.origin !== published.origin ||
      !item.pathname.startsWith(published.pathname) ||
      !item.pathname.endsWith('/') ||
      item.search ||
      item.hash ||
      item.username ||
      item.password ||
      item.href !== url ||
      typeof hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(hash)
    )
      throw new Error('Invalid canonical URL or digest in the search manifest')
  }

  return parsed as SearchManifest
}

async function capture(file: string): Promise<void> {
  const current = await response(SEARCH_MANIFEST)

  if (current.status !== 200 && current.status !== 404)
    throw new Error(`Could not capture the previous search manifest (HTTP ${current.status})`)

  const manifest = current.status === 200 ? readManifest(await current.text()) : {}

  writeFileSync(file, JSON.stringify(manifest))
}

async function waitForRelease(expected: string): Promise<SearchManifest> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const source = await fetchPage(SEARCH_MANIFEST, expected)

      if (createHash('sha256').update(source).digest('hex') === expected)
        return readManifest(source)
      if (attempt === 7) throw new Error('Published search manifest does not match the Pages build')
    } catch (error) {
      if (attempt === 7) throw error
    }

    await setTimeout(5_000)
  }

  throw new Error('Timed out waiting for the published search manifest')
}

async function verify(release: string, manifest: SearchManifest): Promise<void> {
  const [robots, xml, missing, redirect] = await Promise.all([
    fetchPage('robots.txt', release),
    fetchPage('sitemap.xml', release),
    response('site-audit-missing-page/', release),
    response(formerGuide),
  ])
  const locations = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]!)
  const urls = new Set(locations)
  const expectedUrls = Object.keys(manifest)
  const target = redirect.headers.get('location')

  if (
    robots.trim() !== ROBOTS.trim() ||
    urls.size !== locations.length ||
    urls.size !== expectedUrls.length ||
    expectedUrls.some((url) => !urls.has(url))
  )
    throw new Error('Published robots.txt, sitemap and search manifest disagree')
  if (missing.status !== 404) throw new Error('An unknown site path must return HTTP 404')
  if (
    ![301, 308].includes(redirect.status) ||
    !target ||
    new URL(target, formerGuide).href !== new URL('docs/goroutines/', SITE).href
  )
    throw new Error(
      'The former GitHub Pages guide URL must redirect to the same section on the canonical domain',
    )

  const priorityUrls = LANGUAGES.flatMap((language) =>
    priority.map((page) => SITE + pagePath({ language, page })),
  )

  for (const url of priorityUrls) {
    if (!urls.has(url)) throw new Error(`${url}: missing from the published sitemap`)
  }

  const ordered = [...new Set([...priorityUrls, ...expectedUrls])]
  const tab = await openTab()

  try {
    for (let offset = 0; offset < ordered.length; offset += 8) {
      const files = await Promise.all(
        ordered
          .slice(offset, offset + 8)
          .map(async (url) => ({ url, html: await fetchPage(url, release) })),
      )

      for (const page of await inspectSearchHtml(tab, files)) {
        checkSearchHtml(page)
        if (searchContentDigest(page) !== manifest[page.url])
          throw new Error(`${page.url}: published search content does not match the Pages build`)
      }
    }

    for (const language of LANGUAGES) {
      const locale = pagePath({ language, page: '' })
      const resources = await Promise.all(
        ['llms.txt', 'llms-full.txt', 'reference/language/concurrency/index.md'].map((path) =>
          fetchPage(locale + path, release),
        ),
      )

      if (resources.some((body) => !body.startsWith('# ')))
        throw new Error(`${language}: the published Markdown or llms.txt is missing content`)
    }
  } finally {
    await tab.close()
  }

  console.log(
    `[search] Verified published source HTML against all ${urls.size} URLs in the Pages build`,
  )
}

const [, , command, argument, snapshot] = process.argv
const key = process.env.ROOK_INDEXNOW_KEY ?? ''

if (command === 'capture' && argument) await capture(argument)
else if (command === 'verify' && argument && /^[a-f0-9]{64}$/.test(argument)) {
  const manifest = await waitForRelease(argument)

  await verify(argument, manifest)
  if (key && snapshot) {
    const proof = await fetchPage(indexNowKeyPath(key), argument)

    if (proof.trim() !== key) throw new Error('The published IndexNow key does not match')

    const previous = readManifest(readFileSync(snapshot, 'utf8'))
    const count = await notifyIndexNow(key, previous, manifest)

    console.log(`[search] IndexNow notifications accepted for ${count} URLs`)
  }
} else
  throw new Error(
    'usage: search-release.ts capture <file> | verify <manifest sha256> [previous file]',
  )
