import { describe, expect, it, vi } from 'vitest'
import { changedSearchUrls, indexNowKeyPath, notifyIndexNow } from '../scripts/indexnow.ts'
import { blocksSearch, checkSearchHtml, searchContentDigest } from '../scripts/search-artifact.ts'
import type { SearchHtml } from '../scripts/search-html.ts'
import { SITE } from '../site/seo.ts'

describe('site search release', () => {
  const key = 'rook-12345678'
  const original = {
    [`${SITE}docs/`]: 'same',
    [`${SITE}old/`]: 'old',
    [`${SITE}examples/`]: 'first',
  }
  const published = {
    [`${SITE}docs/`]: 'same',
    [`${SITE}examples/`]: 'second',
    [`${SITE}new/`]: 'new',
  }
  const changed = [`${SITE}examples/`, `${SITE}new/`, `${SITE}old/`]

  it('sends only added, changed and removed URLs and accepts HTTP 202', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 202 }))

    expect(changedSearchUrls(original, published)).toEqual(changed)
    await expect(notifyIndexNow(key, original, published, request)).resolves.toBe(3)
    expect(request).toHaveBeenCalledWith(
      'https://api.indexnow.org/indexnow',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          host: new URL(SITE).hostname,
          key,
          keyLocation: `${SITE}${key}.txt`,
          urlList: changed,
        }),
      }),
    )
  })

  it('skips unchanged releases and reports a rejected submission', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }))

    await expect(notifyIndexNow(key, published, published, request)).resolves.toBe(0)
    expect(request).not.toHaveBeenCalled()
    await expect(notifyIndexNow(key, original, published, request)).rejects.toThrow('HTTP 403')
    expect(() => indexNowKeyPath('../wrong-key')).toThrow('Invalid IndexNow')
  })

  it('requires visible content, coherent canonicals, and both languages in each verified page', () => {
    const url = `${SITE}ru/examples/`
    const page: SearchHtml = {
      url,
      canonical: [url],
      title: 'Примеры Rook',
      description: 'Программы на Rook с реализациями на JavaScript.',
      language: 'ru',
      heading: 'Примеры Rook',
      text: 'Программы и исходный код.',
      openGraph: [url, 'Примеры Rook', 'Программы на Rook с реализациями на JavaScript.'],
      structured: [],
      alternates: [
        ['en', `${SITE}examples/`],
        ['ru', url],
        ['x-default', `${SITE}examples/`],
      ],
      robots: [],
      links: [],
      anchors: [],
    }

    expect(() => checkSearchHtml(page)).not.toThrow()
    expect(() => checkSearchHtml({ ...page, heading: '' })).toThrow('heading')
    expect(() => checkSearchHtml({ ...page, canonical: ['/ru/examples/'] })).toThrow('canonical')
    expect(() => checkSearchHtml({ ...page, alternates: page.alternates.slice(0, 2) })).toThrow(
      'alternates',
    )
    expect(() => checkSearchHtml({ ...page, robots: ['noindex'] })).toThrow('indexing')
    expect(() => checkSearchHtml({ ...page, robots: ['max-snippet: 0'] })).toThrow('snippet')
    expect(() => checkSearchHtml({ ...page, structured: ['{'] })).toThrow('JSON-LD')
    expect(blocksSearch('googlebot: nosnippet, follow')).toBe(true)
    expect(blocksSearch('max-snippet: 120, max-image-preview: none')).toBe(false)
    expect(searchContentDigest({ ...page })).toBe(searchContentDigest(page))
    expect(searchContentDigest({ ...page, text: 'Устаревший текст.' })).not.toBe(
      searchContentDigest(page),
    )
  })
})
