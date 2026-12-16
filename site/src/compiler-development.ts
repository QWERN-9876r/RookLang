/// <reference types="vite/client" />

import { compile as compileBrowser } from '../../src/browser.ts'
import type { BrowserCompileResult, BrowserOptions } from '../../src/browser.ts'
import { browserLibrary } from '../../src/browser-library/library.ts'
import { compileModule } from '../../src/compiler/compile.ts'
import { DEVELOPMENT_RUNTIME } from '../../src/compiler/runtime-module.ts'
import runtimeUrl from './sandbox-runtime.js?worker&url'

const address = new URL(runtimeUrl, import.meta.url).href
const runtimeKey = 'rook.sandbox.runtime'
const binding = new RegExp(
  '^import (?:\\{([\\s\\w$,]+)\\} from )?"' + DEVELOPMENT_RUNTIME + '[\\w-]+\\.js";\\n',
  'gm',
)

// Blob workers load a runtime of their own. The main program's runtime is already loaded
// when its async function starts, so component mounting still sees the sandbox's owner.
function executable(code: string, worker = false): string {
  const names: string[] = []
  const body = code.replace(binding, (_statement, identifiers?: string) => {
    if (identifiers)
      names.push(
        ...identifiers
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean),
      )

    return ''
  })

  return [
    ...(worker ? [`await import(${JSON.stringify(address)});`] : []),
    ...(names.length
      ? [`const { ${names.join(', ')} } = globalThis[Symbol.for(${JSON.stringify(runtimeKey)})];`]
      : []),
    body,
  ].join('\n')
}

function compile(
  source: string,
  workerUrl?: string | null,
  options: BrowserOptions = {},
): BrowserCompileResult {
  // The JavaScript tab and the guide's live trace use their existing compiler and runtime.
  if (options.runtime !== 'inline' || options.trace)
    return compileBrowser(source, workerUrl, options)

  const result = compileModule(source, {
    rewriteImports: false,
    workerUrl: workerUrl ?? undefined,
    markup: options.markup ?? false,
    profileFile: 'sandbox.rk',
    library: browserLibrary(),
  })

  if (result.diagnostics.length) return compileBrowser(source, workerUrl, options)

  return {
    code: executable(result.code),
    diagnostics: [],
    warnings: [],
    ...(result.worker === undefined ? {} : { worker: executable(result.worker, true) }),
  }
}

export async function loadCompiler() {
  await import(/* @vite-ignore */ address)

  return { compile }
}
