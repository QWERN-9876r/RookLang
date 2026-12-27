import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'
import { LANGUAGES, pagePath, type Page } from '../seo.ts'
import { referenceLanguages } from './documents.ts'
import { chapterHtml, chapterMarkdown, layout, listHtml, listMarkdown, words } from './render.ts'

const style = new URL('./reference.css', import.meta.url)
const sources = new URL('../../docs/', import.meta.url)
const types: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
}

export function referenceAssets(): Map<string, string> {
  const languages = referenceLanguages()
  const documents = new Map(
    [...languages.values()].flatMap((entries) =>
      entries.map((document) => [document.source, document]),
    ),
  )
  const assets = new Map<string, string>([['reference/style.css', readFileSync(style, 'utf8')]])

  for (const [language, entries] of languages) {
    const index = { language, page: 'reference' }
    const root: Page = { language, page: '' }
    const locale = pagePath(root)
    const t = words(language)
    const overviews = entries.map((document) => document.overview)

    assets.set(
      `${pagePath(index)}index.html`,
      layout(index, t.title, t.intro, `<p>${t.intro}</p>${listHtml(overviews, index)}`),
    )
    assets.set(
      `${pagePath(index)}index.md`,
      `# ${t.title}\n\n${t.intro}\n\n${listMarkdown(overviews, index)}\n`,
    )

    const sections: string[] = []
    const full: string[] = []

    for (const document of entries) {
      const chapters = [document.overview, ...document.chapters]

      sections.push(`## ${document.overview.title}\n\n${listMarkdown(chapters, root)}`)

      for (const chapter of chapters) {
        const path = pagePath(chapter.page)

        assets.set(`${path}index.html`, chapterHtml(document, chapter, documents))
        assets.set(`${path}index.md`, chapterMarkdown(document, chapter, documents))

        full.push(chapterMarkdown({ ...document, status: [] }, chapter, documents, root).trimEnd())
      }
    }

    const other = language === LANGUAGES[0] ? 'ru/llms.txt' : '../llms.txt'
    const otherLabel = language === LANGUAGES[0] ? 'Русский' : 'English'

    assets.set(
      `${locale}llms.txt`,
      [
        '# Rook',
        `> ${t.intro}`,
        t.scope,
        ...sections,
        `## Optional\n\n- [${t.bundle}](llms-full.txt)\n- [${otherLabel}](${other})`,
        '',
      ].join('\n\n'),
    )
    assets.set(`${locale}llms-full.txt`, `# Rook\n\n${t.intro}\n\n${full.join('\n\n---\n\n')}\n`)
  }

  return assets
}

/** The same assets work with the development server, Vite preview and a static host. */
export function reference(): Plugin {
  let entry: string
  const addRouter = (html: string, src: string) =>
    html.replace('</body>', `  <script type="module" src="${src}"></script>\n</body>`)

  return {
    name: 'rooklang-reference',
    buildStart() {
      if (this.meta.watchMode) return

      entry = this.emitFile({
        type: 'chunk',
        id: new URL('../src/layout/reference.ts', import.meta.url).pathname,
      })
    },
    configureServer(server) {
      let assets: Map<string, string> | undefined

      server.watcher.add([sources.pathname, style.pathname])
      server.watcher.on('all', (_event, path) => {
        if (path.startsWith(sources.pathname) || path === style.pathname) assets = undefined
      })

      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '').split('?')[0]!.slice(1)
        const file = path.endsWith('/') ? `${path}index.html` : path

        if (
          !['GET', 'HEAD'].includes(request.method ?? '') ||
          !/^(?:ru\/)?(?:reference(?:\/|$)|llms(?:-full)?\.txt$)/.test(path)
        )
          return next()

        assets ??= referenceAssets()
        if (!path.endsWith('/') && assets.has(`${path}/index.html`)) {
          response.writeHead(308, { Location: `${path.split('/').at(-1)}/` }).end()

          return
        }

        const body = assets.get(file)

        if (body === undefined) {
          response.writeHead(404).end()

          return
        }

        const type = types[file.slice(file.lastIndexOf('.'))]!

        response.writeHead(200, {
          'Content-Type': `${type}; charset=utf-8`,
          'Cache-Control': 'no-cache',
        })

        const page = type === 'text/html' ? addRouter(body, '/src/layout/reference.ts') : body

        response.end(request.method === 'HEAD' ? undefined : page)
      })
    },
    generateBundle() {
      for (const [fileName, source] of referenceAssets()) {
        const root = '../'.repeat(fileName.split('/').length - 1)
        const body = fileName.endsWith('.html')
          ? addRouter(source, root + this.getFileName(entry))
          : source

        this.emitFile({ type: 'asset', fileName, source: body })
      }
    },
  }
}
