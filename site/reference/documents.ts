import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'
import { LANGUAGES, pagePath, SITE, type Page } from '../seo.ts'
import { DOCUMENTS } from './catalog.ts'

const docs = new URL('../../docs/', import.meta.url)
const repository = 'https://github.com/QWERN-9876r/RookLang/blob/HEAD/'
const siteOrigin = new URL(SITE)

interface Heading {
  token: Tokens.Heading
  anchor: string
}

export interface Chapter {
  page: Page
  title: string
  tokens: Token[]
  headings: Heading[]
}

export interface ReferenceDocument {
  source: string
  overview: Chapter
  chapters: Chapter[]
  status: Tokens.Blockquote[]
  anchors: Map<string, Chapter>
}

export function referenceLanguages(): Map<string, ReferenceDocument[]> {
  return new Map(
    LANGUAGES.map((language) => [
      language,
      DOCUMENTS.map((document) => readDocument(document, language)),
    ]),
  )
}

function readDocument(document: (typeof DOCUMENTS)[number], language: string): ReferenceDocument {
  const suffix = language === LANGUAGES[0] ? '' : `.${language}`
  const source = `${document.file}${suffix}.md`
  const path = `reference/${document.id}`
  const tokens = marked.lexer(readFileSync(new URL(source, docs), 'utf8')) as MarkedToken[]
  const [title, ...body] = tokens
  const counts = new Map<string, number>()
  const anchors = new Map<string, Chapter>()
  const chapters: Chapter[] = []
  const status: Tokens.Blockquote[] = []

  if (title?.type !== 'heading' || title.depth !== 1)
    throw new Error(`${source} needs a single opening title`)

  const overview: Chapter = {
    page: { language, page: path },
    title: title.text,
    tokens: [],
    headings: [],
  }
  let current = overview

  for (const token of body) {
    if (token.type === 'html' && token.raw.trim() === '<!-- end of published reference -->') break

    if (token.type === 'heading' && token.depth === 2 && document.chapters.length > 0) {
      const id = document.chapters[chapters.length]

      if (!id) throw new Error(`${source} has an unregistered reference chapter: ${token.text}`)

      current = {
        page: { language, page: `${path}/${id}` },
        title: token.text,
        tokens: [],
        headings: [],
      }
      chapters.push(current)
      anchors.set(anchorOf(token.text, counts), current)
      continue
    }

    if (token.type === 'heading') {
      const anchor = anchorOf(token.text, counts)

      current.headings.push({ token, anchor })
      anchors.set(anchor, current)
    }

    if (current === overview && token.type === 'blockquote') status.push(token)
    current.tokens.push(token)
  }

  if (chapters.length !== document.chapters.length)
    throw new Error(
      `${source} has ${chapters.length} chapters, expected ${document.chapters.length}`,
    )

  return { source, overview, chapters, anchors, status }
}

function anchorOf(title: string, counts: Map<string, number>): string {
  const base = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
    .replaceAll(' ', '-')
  const count = counts.get(base) ?? 0

  counts.set(base, count + 1)

  return count === 0 ? base : `${base}-${count}`
}

export function resolveLink(
  href: string,
  document: ReferenceDocument,
  chapter: Chapter,
  documents: Map<string, ReferenceDocument>,
  markdown: boolean,
): string {
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) {
    const url = new URL(href, SITE)

    if (url.origin !== siteOrigin.origin || !url.pathname.startsWith(siteOrigin.pathname))
      return href

    return localLink(
      url.pathname.slice(siteOrigin.pathname.length) + url.search + url.hash,
      chapter,
    )
  }

  const [path = '', hash = ''] = href.split('#', 2)
  const target = path === '' ? document : documents.get(basename(path))

  if (target) {
    const anchor = hash ? decodeURIComponent(hash) : ''
    const page = (target.anchors.get(anchor) ?? target.overview).page
    const fragment =
      hash && target.anchors.get(anchor)?.headings.some((heading) => heading.anchor === anchor)
        ? `#${hash}`
        : ''

    return localLink(pagePath(page) + (markdown ? 'index.md' : '') + fragment, chapter)
  }

  return new URL(href, `${repository}docs/${document.source}`).href
}

function localLink(path: string, from: Chapter): string {
  return '../'.repeat(pagePath(from.page).split('/').length - 1) + path
}

export function sourceLink(document: ReferenceDocument): string {
  return `${repository}docs/${document.source}`
}
