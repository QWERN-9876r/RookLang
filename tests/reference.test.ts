import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { REFERENCE_PAGES } from '../site/reference/catalog.ts'
import { referenceAssets } from '../site/reference/assets.ts'
import { LANGUAGES, pagePath, SITE, sitemap } from '../site/seo.ts'

const assets = referenceAssets()

describe('static Rook reference', () => {
  it.each(LANGUAGES)('ships indexable HTML and Markdown for every %s chapter', (language) => {
    for (const page of REFERENCE_PAGES) {
      const path = pagePath({ language, page })
      const url = SITE + path
      const html = assets.get(`${path}index.html`)!
      const markdown = assets.get(`${path}index.md`)!

      expect(html).toContain(`<html lang="${language}">`)
      expect(html).toContain(`rel="canonical" href="${url}"`)
      expect(html).toContain('rel="alternate" type="text/markdown" href="./index.md"')
      expect(html).toContain('rel="describedby"')
      expect(html.match(/<h1>/g)).toHaveLength(1)
      expect(html).not.toMatch(/<script(?! type="application\/ld\+json")/i)
      expect(markdown).toMatch(/^# /)

      for (const other of LANGUAGES) {
        expect(html).toContain(
          `hreflang="${other}" href="${SITE + pagePath({ language: other, page })}"`,
        )
      }
    }
  })

  it('keeps section links, code fences, and experimental status in the standalone editions', () => {
    const html = assets.get('reference/server/server-hooks/index.html')!
    const markdown = assets.get('reference/server/server-hooks/index.md')!

    expect(html).toContain('<h1>Hooks on the server</h1>')
    expect(html).toContain('<pre><code')
    expect(html).toContain('<blockquote>')
    expect(markdown).toContain('experimental')
    expect(markdown).toMatch(/>[^\n]+\n\n\S/)
    expect(markdown).toContain('```go')
  })

  it('links to existing repository files from the static reference', () => {
    const repositoryFile =
      /href="https:\/\/github\.com\/QWERN-9876r\/RookLang\/blob\/HEAD\/([^"#?]+)(?:[#?][^"]*)?"/g

    for (const [file, html] of assets) {
      if (!file.endsWith('.html')) continue

      for (const [, path] of html.matchAll(repositoryFile)) {
        expect(existsSync(new URL(`../${path}`, import.meta.url)), `${file} → ${path}`).toBe(true)
      }
    }
  })

  it.each(LANGUAGES)(
    'indexes existing Markdown chapters and the complete %s bundle',
    (language) => {
      const root = pagePath({ language, page: '' })
      const index = assets.get(`${root}llms.txt`)!
      const full = assets.get(`${root}llms-full.txt`)!
      const paths = [...index.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]!)

      expect(index).toMatch(/^# Rook\n\n> /)
      expect(paths).toContain('llms-full.txt')
      expect(full).toContain('SharedArrayBuffer')
      expect(full).toContain('Content<T>')
      expect(full).toContain('go for')
      expect(full).toContain('```go')

      for (const path of paths) {
        const resource = new URL(path, SITE + root).pathname.slice(new URL(SITE).pathname.length)

        expect(assets.has(resource), `${root}llms.txt → ${path}`).toBe(true)
      }
    },
  )

  it('puts canonical HTML in the sitemap and leaves Markdown discoverable from HTML', () => {
    const xml = sitemap(REFERENCE_PAGES)

    expect(xml).toContain(`<loc>${SITE}reference/language/concurrency/</loc>`)
    expect(xml).not.toMatch(/index\.md|llms.*\.txt/)
  })

  it.each(LANGUAGES)(
    'starts the %s agent index with the approved style and practices',
    (language) => {
      const root = pagePath({ language, page: '' })
      const style = pagePath({ language, page: 'reference/style-guide' })
      const practices = pagePath({ language, page: 'reference/best-practices' })
      const index = assets.get(`${root}llms.txt`)!
      const full = assets.get(`${root}llms-full.txt`)!
      const links = [...index.matchAll(/\]\(([^)]+)\)/g)].map(
        ([, href]) => new URL(href!, SITE + root).href,
      )
      const styleHtml = assets.get(`${style}index.html`)!
      const styleMarkdown = assets.get(`${style}index.md`)!
      const practicesMarkdown = assets.get(`${practices}index.md`)!

      expect(links.slice(0, 2)).toEqual([`${SITE}${style}index.md`, `${SITE}${practices}index.md`])
      expect(styleHtml).toContain('UPPER_SNAKE_CASE')
      expect(styleMarkdown).toContain('MAX_RETRIES')
      expect(styleMarkdown).toContain('const OFFSETS = comptime {')
      expect(styleHtml).toContain('comptime dec')
      expect(styleMarkdown).toContain(`${practices}index.md`)
      expect(practicesMarkdown).toContain(`${style}index.md`)
      expect(practicesMarkdown).toContain('hook useCartForm')
      expect(full).toContain('MAX_RETRIES')
      expect(full).toContain('hook useCartForm')

      for (const output of [styleHtml, styleMarkdown, full]) {
        expect(output).not.toMatch(/end of published reference|Open decisions|Открытые вопросы/)
        expect(output).not.toContain('func area(width, height number)')
      }
    },
  )
})
