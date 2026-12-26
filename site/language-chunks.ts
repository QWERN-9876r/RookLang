import { realpathSync } from 'node:fs'
import type { Plugin } from 'vite'

type Language = 'en' | 'ru'

/** Locale paths include translations, guide sections, and raw or virtual example data. */
function moduleLanguage(id: string, root: string): Language | null {
  const path = id.replaceAll('\\', '/')

  for (const language of ['en', 'ru'] as const) {
    if (path.startsWith(`${root}/src/${language}/`) || path === `\0virtual:examples/${language}`)
      return language
  }

  if (path.startsWith(`${root}/examples/ru/`)) return 'ru'
  if (path.startsWith(`${root}/examples/`)) return 'en'

  return null
}

/** Keep language chunks identifiable without merging page entry modules or their side effects. */
export function languageChunks(site: string): Plugin {
  const root = realpathSync(site).replaceAll('\\', '/')
  const languagesOf = (ids: readonly string[]) =>
    new Set(ids.flatMap((id) => moduleLanguage(id, root) ?? []))
  const fileName = (ids: readonly string[]) => {
    const languages = languagesOf(ids)
    const [language] = languages

    return languages.size === 1 ? `assets/${language}/[name]-[hash].js` : 'assets/[name]-[hash].js'
  }

  return {
    name: 'rooklang-language-chunks',
    outputOptions(options) {
      return {
        ...options,
        entryFileNames: (chunk) => fileName(chunk.moduleIds),
        chunkFileNames: (chunk) => fileName(chunk.moduleIds),
      }
    },
    generateBundle(_options, bundle) {
      // A shared helper must never make an ordinary entry or the map load Monaco.
      for (const entry of Object.values(bundle)) {
        if (entry.type !== 'chunk' || !entry.moduleIds.includes(root + '/src/map-editor/app.js'))
          continue

        const seen = new Set<string>()
        const visit = (name: string) => {
          const chunk = bundle[name]

          if (seen.has(name) || chunk?.type !== 'chunk') return
          seen.add(name)
          if (
            chunk.moduleIds.some(
              (id) => id.includes('/monaco-editor/') || id.endsWith('/src/browser.ts'),
            )
          )
            this.error(`${entry.fileName} imports the editor or compiler through ${name}`)
          for (const dependency of chunk.imports) visit(dependency)
        }

        visit(entry.fileName)
      }

      for (const entry of Object.values(bundle)) {
        if (entry.type !== 'chunk' || !entry.isEntry) continue

        const languages = languagesOf(entry.moduleIds)
        const [language] = languages

        if (languages.size === 0) continue

        const seen = new Set<string>()
        const visit = (name: string) => {
          if (seen.has(name)) return
          seen.add(name)

          const chunk = bundle[name]

          if (chunk?.type !== 'chunk') return
          for (const locale of languagesOf(chunk.moduleIds)) {
            if (locale !== language) {
              this.error(
                `${entry.fileName} loads ${locale} data on initial ${language} page load; load the other language only when switching languages`,
              )
            }
          }

          // Dynamic imports are fetched on demand and do not belong to initial page loading.
          for (const dependency of chunk.imports) visit(dependency)
        }

        visit(entry.fileName)
      }
    },
  }
}
