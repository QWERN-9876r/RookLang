import { rookDemo } from './site/rook-demo.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { reference } from './site/reference/assets.ts'
import { REFERENCE_PAGES } from './site/reference/catalog.ts'
import { livePrograms } from './site/live-programs.ts'
import { scenes } from './site/scenes.ts'
import { languageChunks } from './site/language-chunks.ts'
import { sections } from './site/sections.ts'
import { seo } from './site/seo.ts'
import { inlineExampleUi } from './site/src/example-ui.ts'
import { markupOf } from './site/src/server-programs.ts'
import { buildProgram } from './site/programs.ts'
import { rook } from './src/vite.ts'

// The documentation site (site/): its pages are Rook modules compiled by the plugin from
// src/vite.ts. `npm run site:dev` serves it with Vite, `npm run site:build` builds it to site/dist.
// Each language has five pages, each a folder with its index.html: the home page, docs/, examples/,
// playground/ and roadmap/; the English ones are at the root, the Russian ones in ru/. The sections
// of docs/ and examples/ have addresses of their own, docs/goroutines/ (site/sections.ts), and
// scripts/prerender.ts writes each page of the built site with its text in it. examples/ also holds
// the code of the examples that the guide and the page of examples show. Files of site/public (the
// pictures for links, drawn by `npm run site:images`) are copied to the site as they are.

const site = new URL('./site/', import.meta.url).pathname

/** The pages of each language, as folders from its root. */
const PAGES = ['', 'docs', 'examples', 'playground', 'roadmap']

/** Folders of the examples of each language. */
const EXAMPLES: Record<string, string> = {
  en: join(site, 'examples'),
  ru: join(site, 'examples', 'ru'),
}

/**
 * `virtual:examples/en` and `virtual:examples/ru`: the code of the examples of a language by name.
 * It is part of the bundle, so the examples have their code, and their height, when the page is
 * first drawn. Loaded later, they would grow after the browser had scrolled to a link like
 * `#state`, and the text would jump.
 *
 * The catalog imports display text up front. Executable programs and their dependencies
 * stay in lazy modules for the sandbox.
 * `HANDWRITTEN` has the same programs written in JavaScript by hand, for the examples that compare
 * the two: the files of js/<name>/, `<name>.js` first.
 */
function examples(): Plugin {
  const prefix = 'virtual:examples/'
  const programPrefix = 'virtual:program/'
  const tracePrefix = 'virtual:trace/'
  const handwrittenPrefix = 'virtual:examples-handwritten/'
  const compiled = new Map<string, ReturnType<typeof buildProgram>>()

  function compileExample(input: string, trace: boolean) {
    if (trace) return buildProgram(input, { markup: markupOf(input), trace })

    const cached = compiled.get(input)

    if (cached) return cached

    const built = buildProgram(input, { markup: markupOf(input) })

    compiled.set(input, built)

    return built
  }

  return {
    name: 'rooklang-examples',
    resolveId: (source) => {
      if (source.startsWith(prefix) && source.slice(prefix.length) in EXAMPLES) return `\0${source}`
      if (source.startsWith(programPrefix) || source.startsWith(tracePrefix)) return `\0${source}`
      if (
        source.startsWith(handwrittenPrefix) &&
        source.slice(handwrittenPrefix.length) in EXAMPLES
      )
        return `\0${source}`

      return null
    },
    load(id) {
      const prefixMatch = [prefix, programPrefix, tracePrefix, handwrittenPrefix].find((item) =>
        id.startsWith(`\0${item}`),
      )

      if (!prefixMatch) return null

      const [language, program] = id.slice(prefixMatch.length + 1).split('/')
      const dir = EXAMPLES[language!]!
      const read = (path: string) => {
        this.addWatchFile(path)

        return readFileSync(path, 'utf8').trimEnd()
      }

      if (program) {
        const source =
          program === 'playground-start'
            ? read(join(site, 'src', language!, 'strings.rk')).match(
                /playgroundStart: `([^`]*)`/,
              )![1]!
            : read(join(dir, program + '.rk'))
        const loadingDots = read(join(site, '../packages/rook-ui/loading-dots.rk'))
        const input = inlineExampleUi(source, loadingDots)
        const trace = prefixMatch === tracePrefix
        const built = compileExample(input, trace)
        const loader = trace
          ? ''
          : `export const loadTrace = () => import('${tracePrefix}${language}/${program}');`

        return `${built.imports}
export const program = ${built.value};
${loader}`
      }

      const code: Record<string, string> = {}
      const programs: string[] = []
      const handwritten: Record<string, { name: string; code: string }[]> = {}
      const handwrittenNames: string[] = []
      const generated: Record<string, string> = {}

      for (const file of readdirSync(dir).sort()) {
        if (!file.endsWith('.rk') || file === 'map-editor.rk') continue

        const name = file.slice(0, -'.rk'.length)

        if (prefixMatch === prefix) {
          code[name] = read(join(dir, file))
          programs.push(
            `${JSON.stringify(name)}: () => import('${programPrefix}${language}/${name}')`,
          )
        }
      }

      programs.push(
        `'playground-start': () => import('${programPrefix}${language}/playground-start')`,
      )

      for (const example of readdirSync(join(dir, 'js'))) {
        // The island's source files are loaded on demand by its own tabs.
        if (example === 'map-editor') continue

        const files = readdirSync(join(dir, 'js', example)).sort((a, b) =>
          a === `${example}.js` ? -1 : b === `${example}.js` ? 1 : a.localeCompare(b),
        )

        if (prefixMatch === handwrittenPrefix) {
          const source = read(join(dir, example + '.rk'))
          const loadingDots = read(join(site, '../packages/rook-ui/loading-dots.rk'))

          generated[example] = compileExample(inlineExampleUi(source, loadingDots), false).data.code
          handwritten[example] = files.map((name) => ({
            name,
            code: read(join(dir, 'js', example, name)),
          }))
        }

        handwrittenNames.push(example)
      }

      if (prefixMatch === prefix) {
        return [
          `export const PROGRAMS = { ${programs.join(', ')} };`,
          `export const EXAMPLES = ${JSON.stringify(code)};`,
          `export const HANDWRITTEN_NAMES = ${JSON.stringify(handwrittenNames)};`,
          '',
        ].join('\n')
      }

      return `export const HANDWRITTEN = ${JSON.stringify(handwritten)};
export const GENERATED = ${JSON.stringify(generated)};`
    },
  }
}

function sandboxProfiler(): Plugin {
  const compiler = join(site, 'src/compiler.ts')
  let enabled = false

  return {
    name: 'rooklang-sandbox-profiler',
    configResolved(config) {
      enabled = config.command === 'serve' || config.mode === 'development'
    },
    load(id) {
      return enabled && id === compiler
        ? 'export const loadCompiler = () => import("./compiler-development.ts").then(module => module.loadCompiler())'
        : null
    },
  }
}

/** Inline font-face declarations so font requests start with the document, not a CSS request. */
function inlineFontStyles(): Plugin {
  return {
    name: 'rooklang-inline-font-styles',
    enforce: 'post',
    generateBundle(_options, bundle) {
      // The reference entry also imports the fonts as a URL. Only inline the stylesheet
      // linked by the interactive HTML entries.
      const documents = Object.values(bundle).filter(
        (output) => output.type === 'asset' && output.fileName.endsWith('.html'),
      )
      const fonts = Object.values(bundle).find((output) => {
        if (output.type !== 'asset' || !output.fileName.endsWith('.css')) return false

        const css =
          typeof output.source === 'string'
            ? output.source
            : new TextDecoder().decode(output.source)

        return (
          css.includes('@font-face') &&
          css.includes('Geist Variable') &&
          documents.some(
            (doc) => doc.type === 'asset' && String(doc.source).includes(output.fileName),
          )
        )
      })

      if (!fonts || fonts.type !== 'asset')
        throw new Error('Vite did not emit the font-face stylesheet')

      const css =
        typeof fonts.source === 'string' ? fonts.source : new TextDecoder().decode(fonts.source)
      // Keep the emitted stylesheet for dynamic imports that still preload it.
      let rewritten = 0

      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'asset' || !fileName.endsWith('.html')) continue

        const html =
          typeof output.source === 'string'
            ? output.source
            : new TextDecoder().decode(output.source)
        const updated = html.replace(
          /<link rel="stylesheet"[^>]*href="([^"]+\.css)"[^>]*>/g,
          (tag, href: string) => {
            if (posix.normalize(posix.join(posix.dirname(fileName), href)) !== fonts.fileName)
              return tag

            rewritten++

            const inlineCss = css.replace(
              /url\((['"]?)([^'")]+)\1\)/g,
              (match: string, quote: string, value: string) => {
                if (/^(?:data:|https?:|\/)/.test(value)) return match

                const asset = posix.normalize(posix.join(posix.dirname(fonts.fileName), value))
                const relative = posix.relative(posix.dirname(fileName), asset)
                const path = relative.startsWith('.') ? relative : `./${relative}`

                return `url(${quote}${path}${quote})`
              },
            )

            return `<style>${inlineCss}</style>`
          },
        )

        output.source = updated
      }

      if (rewritten === 0) throw new Error('No HTML page references the font-face stylesheet')
    },
  }
}

/** Lets the page wait for its entry module before the first frame. The page is drawn again by the
 * module, and replacing named parts of it during a view transition would skip the transition,
 * while a stage canvas would be captured before it is drawn. The dev client must not wait for it. */
function renderBlockingEntry(): Plugin {
  return {
    name: 'rooklang-render-blocking-entry',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(
          /<script\b(?=[^>]*\btype="module")(?=[^>]*\bsrc="(?!\/@))(?![^>]*\bblocking=)([^>]*)>/g,
          '<script$1 blocking="render">',
        )
      },
    },
  }
}

export default defineConfig({
  root: site,
  // Relative paths to the assets: GitHub Pages serves the site from /<repository>/, and
  // site/server/main.rk from the root.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The editor of VS Code in the playground is one chunk of some 3.5 MB, loaded only when the
    // playground comes into view.
    chunkSizeWarningLimit: 4000,
    rolldownOptions: {
      // Merging the shared interop runtime into Monaco makes the map editor download Monaco.
      experimental: { chunkOptimization: false },
      input: ['', 'ru'].flatMap((language) =>
        PAGES.map((page) => join(site, language, page, 'index.html')),
      ),
    },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  plugins: [
    rook({ declarations: false }),
    rookDemo(site),
    sandboxProfiler(),
    examples(),
    languageChunks(site),
    scenes(site),
    livePrograms(),
    seo(site, [...PAGES, ...REFERENCE_PAGES]),
    reference(),
    sections(),
    inlineFontStyles(),
    renderBlockingEntry(),
  ],
})
