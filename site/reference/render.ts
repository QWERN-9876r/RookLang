import { marked, Renderer, type Token } from 'marked'
import { headTags, LANGUAGES, pagePath, tagsHtml, type Page } from '../seo.ts'
import { resolveLink, sourceLink, type Chapter, type ReferenceDocument } from './documents.ts'

export const WORDS = {
  en: {
    title: 'Rook reference',
    intro:
      'Style guide, best practices, and specifications for the Rook language, browser markup, and server components.',
    guide: 'Interactive guide',
    examples: 'Examples',
    chapters: 'Chapters',
    topics: 'On this page',
    source: 'Markdown source on GitHub',
    index: 'Documentation index',
    bundle: 'Full documentation',
    scope:
      'When writing or reviewing .rk code, start with the style guide and best practices. Use the specifications for syntax, behavior, and limitations. The full documentation combines these sources in one file.',
    fallback: 'Syntax, runtime behavior and examples in the Rook technical reference.',
    family: {
      language: 'Rook language',
      components: 'Rook browser components',
      server: 'Rook server',
    },
  },
  ru: {
    title: 'Справочник Rook',
    intro:
      'Гайд по стилю, практики работы с Rook и спецификации языка, браузерной разметки и серверных компонентов.',
    guide: 'Интерактивное руководство',
    examples: 'Примеры',
    chapters: 'Главы',
    topics: 'На этой странице',
    source: 'Исходный Markdown на GitHub',
    index: 'Оглавление документации',
    bundle: 'Вся документация',
    scope:
      'При написании и проверке кода .rk начните с гайда по стилю и практик работы с языком. Синтаксис, поведение и ограничения описаны в спецификациях. Полная версия объединяет эти материалы в один файл.',
    fallback: 'Синтаксис, поведение и примеры в техническом справочнике Rook.',
    family: {
      language: 'Язык Rook',
      components: 'Компоненты Rook в браузере',
      server: 'Сервер Rook',
    },
  },
} as const

export function words(language: string) {
  return language === 'ru' ? WORDS.ru : WORDS.en
}

export function escape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function plain(value: string): string {
  return value.replace(/[`*_]/g, '').trim()
}

export function heading(chapter: Chapter): string {
  return plain(chapter.title.replace(/^\d+\. /, ''))
}

function summary(chapter: Chapter): string {
  const first = chapter.tokens.find(
    (token) => token.type === 'paragraph' && !/^(?:\*\*|\[)(?:English|Русский)/.test(token.raw),
  )
  const firstParagraph = first?.raw.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ')
  const text = plain(firstParagraph ?? '')

  if (!text) return `${heading(chapter)}. ${words(chapter.page.language).fallback}`
  if (text.length <= 157) return text

  const wordEnd = text.lastIndexOf(' ', 157)

  return `${text.slice(0, wordEnd > 0 ? wordEnd : 157).trimEnd()}…`
}

export function layout(
  page: Page,
  heading: string,
  description: string,
  content: string,
  series?: string,
): string {
  const language = page.language
  const t = words(language)
  const root = '../'.repeat(pagePath(page).split('/').length - 1)
  const locale = language === LANGUAGES[0] ? '' : `${language}/`
  const others = language === LANGUAGES[0] ? 'ru' : 'en'
  const title = heading === t.title ? t.title : `${heading} — ${series ?? t.title}`
  const basic = `<title>${escape(title)}</title>\n<meta name="description" content="${escape(description)}">`

  return `<!DOCTYPE html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${basic}
  ${tagsHtml(headTags(basic, page))}
  <link rel="stylesheet" href="${root}reference/style.css">
</head>
<body>
  <header>
    <nav>
      <a href="${root}${locale}reference/">${t.title}</a>
      <a href="${root}${locale}docs/">${t.guide}</a>
      <a href="${root}${locale}examples/">${t.examples}</a>
      <a href="${root}${pagePath({ ...page, language: others })}" hreflang="${others}">${others === 'ru' ? 'Русский' : 'English'}</a>
    </nav>
  </header>
  <main>
    <h1>${escape(heading)}</h1>
    ${content}
  </main>
  <footer>
    <a href="./index.md">Markdown</a>
    <a href="${root}${locale}llms.txt">llms.txt</a>
    <a href="${root}${locale}llms-full.txt">${t.bundle}</a>
  </footer>
</body>
</html>
`
}

export function listHtml(chapters: Chapter[], from: Page): string {
  const root = '../'.repeat(pagePath(from).split('/').length - 1)

  return `<ul>${chapters
    .map(
      (chapter) =>
        `<li><a href="${root}${pagePath(chapter.page)}">${escape(heading(chapter))}</a></li>`,
    )
    .join('')}</ul>`
}

export function chapterHtml(
  document: ReferenceDocument,
  chapter: Chapter,
  documents: Map<string, ReferenceDocument>,
): string {
  const t = words(chapter.page.language)
  const renderer = new Renderer()
  const link = renderer.link.bind(renderer)
  const image = renderer.image.bind(renderer)
  const headings = new Map(chapter.headings.map(({ token, anchor }) => [token, anchor]))

  renderer.link = (token) =>
    link({ ...token, href: resolveLink(token.href, document, chapter, documents, false) })
  renderer.image = (token) =>
    image({ ...token, href: resolveLink(token.href, document, chapter, documents, false) })
  renderer.heading = function (token) {
    const depth = Math.max(2, token.depth - (chapter === document.overview ? 0 : 1))
    const anchor = headings.get(token)

    return `<h${depth}${anchor ? ` id="${escape(anchor)}"` : ''}>${this.parser.parseInline(token.tokens)}</h${depth}>\n`
  }

  const owner =
    chapter === document.overview
      ? ''
      : `<p><a href="../">${escape(heading(document.overview))}</a></p>`
  const topics = chapter.headings.filter(
    ({ token }) => token.depth <= (chapter === document.overview ? 2 : 3),
  )
  const toc =
    topics.length > 1
      ? `<nav aria-label="${t.topics}"><h2>${t.topics}</h2><ul>${topics
          .map(
            ({ token, anchor }) =>
              `<li><a href="#${encodeURIComponent(anchor)}">${escape(plain(token.text))}</a></li>`,
          )
          .join('')}</ul></nav>`
      : ''
  const status =
    chapter === document.overview || !document.status.length
      ? ''
      : marked.parser(document.status, { renderer })
  const contents = marked.parser(chapter.tokens, { renderer })
  const chapters =
    chapter === document.overview && document.chapters.length
      ? `<h2>${t.chapters}</h2>${listHtml(document.chapters, chapter.page)}`
      : ''
  const source = `<p><a href="${sourceLink(document)}">${t.source}</a></p>`
  const family = document.overview.page.page.split('/')[1] as keyof typeof t.family

  return layout(
    chapter.page,
    heading(chapter),
    summary(chapter),
    owner + status + toc + contents + chapters + source,
    chapter === document.overview ? undefined : t.family[family],
  )
}

export function chapterMarkdown(
  document: ReferenceDocument,
  chapter: Chapter,
  documents: Map<string, ReferenceDocument>,
  from = chapter.page,
): string {
  const origin = { ...chapter, page: from }

  const rewrite = (token: Token): string => {
    let raw = token.raw

    void marked.walkTokens([token], (child) => {
      if ((child.type !== 'link' && child.type !== 'image') || typeof child.href !== 'string')
        return

      const href = resolveLink(child.href, document, origin, documents, true)

      if (href === child.href) return

      const target = child.raw.lastIndexOf(`](${child.href}`)

      if (target === -1) return

      const updated =
        child.raw.slice(0, target + 2) + href + child.raw.slice(target + 2 + child.href.length)

      raw = raw.replace(child.raw, updated)
    })

    return raw
  }

  const entries =
    chapter === document.overview && document.chapters.length
      ? `\n\n## ${words(from.language).chapters}\n\n${listMarkdown(document.chapters, from)}`
      : ''

  const body = chapter.tokens.map(rewrite).join('').trim()
  const status =
    chapter === document.overview ? [] : document.status.map((token) => rewrite(token).trim())

  return [`# ${heading(chapter)}`, ...status, body + entries, ''].join('\n\n')
}

export function listMarkdown(chapters: Chapter[], from: Page): string {
  const root = '../'.repeat(pagePath(from).split('/').length - 1)

  return chapters
    .map(
      (chapter) =>
        `- [${heading(chapter)}](${root}${pagePath(chapter.page)}index.md): ${summary(chapter)}`,
    )
    .join('\n')
}
