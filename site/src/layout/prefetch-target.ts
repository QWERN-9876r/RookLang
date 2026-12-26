// Whether an internal link points to a page worth warming. The guide and the examples draw their
// sections in the same document: a link to another section of the same folder is followed by
// sections.rk without loading HTML, so there is nothing to prefetch for it.

/** The folder of a section: /docs/ of /docs/goroutines/. */
function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/', path.length - 2) + 1)
}

function targetOf(href: string, current: string, keepHash: boolean): string | null {
  let url: URL
  let here: URL

  try {
    url = new URL(href, current)
    here = new URL(current)
  } catch {
    return null
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.origin !== here.origin) return null

  if (!keepHash) url.hash = ''
  if (url.pathname === here.pathname && url.search === here.search) return null

  const name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)

  if (name !== '' && name.includes('.') && !name.endsWith('.html')) return null

  // The links between sections of the same guide or example stay in the page (sections.rk).
  const path = here.pathname.replace(/\/index\.html$/, '/')
  const folder = /\/(?:docs|examples)\/$/.test(path) ? path : folderOf(path)

  if (/\/(?:docs|examples)\/$/.test(folder) && folderOf(url.pathname) === folder) return null

  return url.href
}

/** The address to prefetch for `href`, or null for the current page, another site, or a file. */
export function prefetchTarget(href: string, current: string): string | null {
  return targetOf(href, current, false)
}

/**
 * The address to prerender for `href`: as `prefetchTarget`, but with the hash kept, because a
 * prerender starts for a link only when its whole address, fragment included, matches.
 */
export function prerenderTarget(href: string, current: string): string | null {
  return targetOf(href, current, true)
}
