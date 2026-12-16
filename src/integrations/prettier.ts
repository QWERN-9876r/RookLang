import { util as prettierUtil } from 'prettier'
import type { Parser, Plugin, Printer } from 'prettier'
import type { Markup } from '../compiler/compile.ts'
import { formatDiagnostic } from '../compiler/diagnostics.ts'
import { format } from '../language-service/format.ts'
import { tokenize } from '../compiler/lexer/lexer.ts'
import { markupFor } from '../project/config.ts'
import { parse as parseRook } from '../compiler/parser/parser.ts'
import { SourceFile } from '../compiler/source.ts'

interface RookDocument {
  source: string
  markup: Markup
}

const parser: Parser<RookDocument> = {
  parse(source, options) {
    const markup = source.includes('rooklang/server') ? 'html' : markupFor(options.filepath)
    const result = parseRook(source, { markup, preserveHooks: true })

    if (result.diagnostics.length > 0) {
      const file = new SourceFile(options.filepath, source)

      throw new SyntaxError(
        result.diagnostics.map((diagnostic) => formatDiagnostic(file, diagnostic)).join('\n'),
      )
    }

    return { source, markup }
  },
  astFormat: 'rook',
  locStart: () => 0,
  locEnd: (document) => document.source.length,
}

const printer: Printer<RookDocument> = {
  print(path, options) {
    const document = path.node
    const result = format(document.source, {
      markup: document.markup,
      tabWidth: options.tabWidth,
      useTabs: options.useTabs,
    })

    if (result.diagnostics.length > 0) {
      const file = new SourceFile(options.filepath, document.source)

      throw new SyntaxError(
        result.diagnostics.map((diagnostic) => formatDiagnostic(file, diagnostic)).join('\n'),
      )
    }

    return formatQuotes(result.code, options.singleQuote, options.jsxSingleQuote)
  },
}

const plugin: Plugin<RookDocument> = {
  languages: [
    { name: 'Rook', parsers: ['rook'], extensions: ['.rk'], vscodeLanguageIds: ['rook'] },
  ],
  parsers: { rook: parser },
  printers: { rook: printer },
}

export default plugin

function formatQuotes(source: string, singleQuote: boolean, jsxSingleQuote: boolean): string {
  const { tokens } = tokenize(source)
  let output = ''
  let offset = 0

  for (const token of tokens) {
    if (token.kind !== 'String' && token.kind !== 'JsxString') continue

    const quote = token.kind === 'JsxString' ? jsxSingleQuote : singleQuote

    output += source.slice(offset, token.start)
    output += prettierUtil.makeString(token.text.slice(1, -1), quote ? "'" : '"', true)
    offset = token.end
  }

  return output + source.slice(offset)
}
