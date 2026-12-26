import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import {
  headTags,
  LANGUAGES,
  pagePath,
  sitemap,
  tagsHtml,
  withoutTags,
  type Page,
} from '../site/seo.ts'
import { REFERENCE_PAGES } from '../site/reference/catalog.ts'
import { sectionDescription } from '../site/section-search-data.ts'
import { deeper, SECTIONED, sectionPage } from '../site/sections.ts'
import { openTab, type Tab } from './chrome.ts'
import { writeIndexNowKey } from './indexnow.ts'
import { verifySearchArtifact } from './search-artifact.ts'

// Writes the pages of the built site (site/dist) with their text in them, for search engines and
// for the previews of links, which read the HTML and do not run the scripts. Each page is opened in
// headless Chrome, as a visitor sees it, and what it has drawn is saved to its index.html; when the
// page loads, its scripts draw it again, alive. The guide and the examples get a page for each
// section, docs/goroutines/, with its own title, description and tags (site/seo.ts), and the
// sitemap lists them and their index pages. `npm run site:build` runs it after
// Vite. The path to Chrome is taken from $CHROME, else the usual ones are tried.

const dist = new URL('../site/dist/', import.meta.url).pathname

/** The other pages that are written with their text; the playground is an editor. */
const PLAIN_PAGES = ['', 'roadmap']

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

/** Serves the built site; a section that has no page yet gets the page that draws it. */
function serve(): Promise<[Server, string]> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://site').pathname).slice(1)
    const file = join(dist, path === '' || path.endsWith('/') ? `${path}index.html` : path)
    const section = sectionPage(path)
    let body: string | Buffer | null = null

    if (existsSync(file) && statSync(file).isFile()) body = readFileSync(file)
    else if (section !== null)
      body = deeper(readFileSync(join(dist, section, 'index.html'), 'utf8'))

    response.writeHead(body === null ? 404 : 200, {
      'content-type':
        body === null || section !== null
          ? TYPES['.html']!
          : (TYPES[extname(file)] ?? 'application/octet-stream'),
      // Start isolated on the first load. The public site's service worker reloads the document
      // to add these headers, which can interrupt the first snapshot.
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
    })
    response.end(body ?? 'Not found')
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve([server, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`])
    })
  })
}

/** Opens a page and waits until it is drawn, with its fonts. */
async function draw(tab: Tab, url: string): Promise<void> {
  await tab.open(url)

  const ready = await tab.evaluate<boolean>(`(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let i = 0; i < 100 && !document.querySelector('main h1'); i++) await wait(50);
    await document.fonts.ready;
    await wait(300);
    return !!document.querySelector('main h1')?.textContent?.trim();
  })()`)

  if (!ready) throw new Error(`${url} did not render a main heading`)

  const isolated = await tab.evaluate<boolean>(
    'crossOriginIsolated && typeof SharedArrayBuffer === "function"',
  )

  if (!isolated)
    throw new Error(`${url} is not cross-origin isolated; shared memory is unavailable`)
}

/** The sections of the page, in order: the links to the folders next to the current one. */
const SECTION_IDS = `(() => {
  const folder = (path) => path.slice(0, path.lastIndexOf('/', path.length - 2) + 1);
  const here = location.pathname;
  const ids = [...document.querySelectorAll('a[href]')]
    .map((link) => new URL(link.href))
    .filter((url) => url.origin === location.origin && url.pathname !== here && folder(url.pathname) === here)
    .map((url) => decodeURIComponent(url.pathname.slice(here.length, -1)));
  return [...new Set(ids)];
})()`

/**
 * Leaves only the section shown, so that each page has its own text, and describes it: by the
 * section description or its first paragraph, or the description of the selected example.
 */
const ONE_SECTION = `(() => {
  for (const hidden of document.querySelectorAll('article[hidden], [data-stage][hidden]')) hidden.remove();
  const section = document.querySelector('article[data-section]');
  const fallback = section?.querySelector('p') ?? document.querySelector('[data-example-summary]');
  const text = (${sectionDescription.toString()})(section?.dataset.description || fallback?.textContent || '');
  if (text === '') return;
  document.querySelector('meta[name="description"]').setAttribute('content', text);
})()`

/** Writes a page drawn in the tab, with the tags of its address. */
async function save(tab: Tab, page: Page): Promise<void> {
  const drawn = await tab.evaluate<string>('document.documentElement.outerHTML')
  // The scripts gave some elements absolute addresses on this server, as an image from new URL().
  // Vite's dynamic import helper adds a modulepreload link for the compiler while the page draws;
  // it is not part of the build and would make every visit preload the compiler before it is used.
  const up = '../'.repeat(pagePath(page).split('/').length - 1) || './'
  const saved = drawn
    .replaceAll(origin, up)
    .replace(/<link\b(?=[^>]*\brel="modulepreload")(?=[^>]*\bas="script")[^>]*>\s*/g, '')
    .replace(
      /<script\b(?=[^>]*\bid="rook-coi-serviceworker")[^>]*><\/script>/,
      `<script id="rook-coi-serviceworker" src="${up}coi-serviceworker.js"></script>`,
    )
    .replace(
      /url\((['"]?)(?:\.\/|\.\.\/)*assets\/([^)'"]+)\1\)/g,
      (_url, quote: string, asset: string) => `url(${quote}${up}assets/${asset}${quote})`,
    )
  const html = `<!doctype html>\n${saved}\n`
  const tags = tagsHtml(headTags(html, page))
  const folder = join(dist, pagePath(page))

  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'index.html'),
    withoutTags(html).replace('</head>', `    ${tags}\n  </head>`),
  )
}

console.log('[prerender] Starting headless Chrome to render the site')

const [server, origin] = await serve()
const tab = await openTab()
const sections = new Map<string, string[]>()
let written = 0

try {
  await tab.beforeLoad('globalThis[Symbol.for("rook.site.prerender")] = true')
  for (const language of LANGUAGES) {
    for (const folder of PLAIN_PAGES) {
      const page = { language, page: folder }

      await draw(tab, origin + pagePath(page))
      await save(tab, page)
      written++
    }

    for (const folder of SECTIONED) {
      const page = { language, page: folder }

      if (folder === 'docs') {
        await tab.evaluate('localStorage.removeItem("rook.docs.visited")')
      }

      await draw(tab, origin + pagePath(page))

      const ids = await tab.evaluate<string[]>(SECTION_IDS)
      const others = sections.get(folder)

      if (ids.length === 0) throw new Error(`${pagePath(page)} has no sections`)
      if (others && others.join() !== ids.join()) {
        throw new Error(
          `${pagePath(page)} has other sections than in ${LANGUAGES[0]}: ${ids.join(', ')}`,
        )
      }

      sections.set(folder, ids)
      console.log(`[prerender] ${pagePath(page)}: rendering ${ids.length} sections`)
      await save(tab, page)
      written++

      for (const [index, id] of ids.entries()) {
        const section = { language, page: `${folder}/${id}` }

        await draw(tab, origin + pagePath(section))
        await tab.evaluate(ONE_SECTION)
        await save(tab, section)
        written++
        if ((index + 1) % 10 === 0 && index + 1 < ids.length) {
          console.log(`[prerender] ${pagePath(page)}: ${index + 1}/${ids.length} sections rendered`)
        }
      }
    }
  }

  const pages = [
    ...PLAIN_PAGES,
    ...SECTIONED.flatMap((folder) => [
      folder,
      ...(sections.get(folder) ?? []).map((id) => `${folder}/${id}`),
    ]),
    'playground',
    ...REFERENCE_PAGES,
  ]

  writeFileSync(join(dist, 'sitemap.xml'), sitemap(pages))
  await verifySearchArtifact(tab, dist, pages)
  writeIndexNowKey(dist, process.env.ROOK_INDEXNOW_KEY ?? '')
  console.log(`prerendered ${written} pages; the sitemap has ${pages.length * LANGUAGES.length}`)
} finally {
  await tab.close()
  server.close()
}
