import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { expect, it } from 'vitest'
import { languageChunks } from '../site/language-chunks.ts'

it.each(['en', 'ru'])(
  'keeps %s data eager and the other language in a lazy chunk',
  async (language) => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-locale-'))
    const other = language === 'en' ? 'ru' : 'en'

    try {
      for (const locale of ['en', 'ru']) {
        mkdirSync(join(dir, 'src', locale), { recursive: true })
        writeFileSync(join(dir, 'src', locale, 'data.js'), `export const text = '${locale} data';`)
      }

      writeFileSync(
        join(dir, 'src', language, 'main.js'),
        `import { text } from './data.js';
      document.body.textContent = text;
      globalThis.switchLanguage = () => import('../${other}/data.js');`,
      )
      writeFileSync(
        join(dir, 'index.html'),
        `<script type="module" src="./src/${language}/main.js"></script>`,
      )

      const result = await build({
        configFile: false,
        root: dir,
        logLevel: 'silent',
        plugins: [languageChunks(dir)],
        build: { write: false, minify: false },
      })

      if (Array.isArray(result) || !('output' in result))
        throw new Error('expected a single bundle')

      const chunks = result.output.filter((file) => file.type === 'chunk')
      const initial = chunks.find((chunk) => chunk.isEntry)!
      const lazy = chunks.find((chunk) => chunk.fileName.startsWith(`assets/${other}/`))!

      expect(initial.fileName).toMatch(new RegExp(`^assets/${language}/`))
      expect(initial.code).toContain(`${language} data`)
      expect(initial.code).not.toContain(`${other} data`)
      expect(initial.imports).not.toContain(lazy.fileName)
      expect(initial.dynamicImports).toContain(lazy.fileName)
      expect(lazy.code).toContain(`${other} data`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

it('rejects a static dependency on the other language', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-mixed-locale-'))

  try {
    mkdirSync(join(dir, 'src', 'en'), { recursive: true })
    mkdirSync(join(dir, 'src', 'ru'), { recursive: true })
    writeFileSync(join(dir, 'src', 'ru', 'data.js'), 'export const text = "Russian";')
    writeFileSync(
      join(dir, 'src', 'en', 'main.js'),
      'import { text } from "../ru/data.js"; document.body.textContent = text;',
    )
    writeFileSync(join(dir, 'index.html'), '<script type="module" src="./src/en/main.js"></script>')

    await expect(
      build({
        configFile: false,
        root: dir,
        logLevel: 'silent',
        plugins: [languageChunks(dir)],
        build: { write: false },
      }),
    ).rejects.toThrow('load the other language only when switching languages')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
