import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { compile } from '../src/index.ts'

// Keep the compiler on the build machine. The live pieces use the regular Vite Rook plugin.
export function rookDemo(site: string): Plugin {
  const id = 'virtual:rook-demo'

  return {
    name: 'rook-demo',
    resolveId(source) {
      return source === id ? '\0' + id : null
    },
    load(source) {
      if (source !== '\0' + id) return null

      const read = (file: string) => {
        this.addWatchFile(file)

        return readFileSync(file, 'utf8').trimEnd()
      }
      const demos = ['dom', 'pixi', 'custom'].map((name) => {
        const filename = resolve(site, 'rook-demo', name + '.rk')
        const rook = read(filename)
        const result = compile(rook, { filename, markup: true })

        if (result.diagnostics.length) this.error(result.diagnostics[0]!.message)

        const decorator =
          name === 'custom'
            ? rook.slice(rook.indexOf('class Token'))
            : read(resolve(site, '../packages/rook-' + name + '/index.rk')).split(
                'comptime dec scene',
              )[0]!

        return { rook, js: result.code.trimEnd(), decorator: decorator.trimEnd() }
      })

      return 'export const demos = ' + JSON.stringify(demos)
    },
  }
}
