import { isAbsolute, relative, sep } from 'node:path'
import {
  ErrorCodes,
  ResponseError,
  TextEdit,
  type Connection,
  type TextDocumentIdentifier,
  type TextDocuments,
} from 'vscode-languageserver/node'
import type { TextDocument } from 'vscode-languageserver-textdocument'
import { markupFor } from '../../../src/project/config.ts'
import type { Compiler } from './compiler.mts'
import { toDefinition } from './navigation.mts'

export function registerEditing(
  connection: Connection,
  documents: TextDocuments<TextDocument>,
  filename: (uri: string) => string | undefined,
  compilerFor: (path: string | undefined) => Promise<Compiler>,
  roots: () => string[],
): void {
  async function edit<Result>(
    target: TextDocumentIdentifier,
    action: (document: TextDocument, compiler: Compiler, path: string | undefined) => Result,
  ): Promise<Result | null> {
    const document = documents.get(target.uri)

    if (!document) return null

    const path = filename(target.uri)
    const version = document.version

    try {
      const compiler = await compilerFor(path)

      if (documents.get(target.uri) !== document || document.version !== version) return null

      return action(document, compiler, path)
    } catch (error) {
      throw new ResponseError(
        ErrorCodes.InvalidRequest,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  function scope(path: string | undefined) {
    const root =
      path &&
      roots()
        .filter((candidate) => {
          const name = relative(candidate, path)

          return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`)
        })
        .sort((a, b) => b.length - a.length)[0]
    const opened = new Map<string, string>()

    for (const document of documents.all()) {
      const file = filename(document.uri)

      if (file) opened.set(file, document.getText())
    }

    return { filename: path, root, documents: opened }
  }

  connection.onReferences(({ textDocument, position, context }) =>
    edit(textDocument, (document, compiler, path) =>
      compiler
        .references(document.getText(), document.offsetAt(position), scope(path))
        .flatMap((reference) =>
          context.includeDeclaration || !reference.declaration
            ? (toDefinition(document.uri, reference) ?? [])
            : [],
        ),
    ),
  )

  connection.onRenameRequest(({ textDocument, position, newName }) =>
    edit(textDocument, (document, compiler, path) => {
      const changes: Record<string, TextEdit[]> = {}

      for (const entry of compiler.rename(
        document.getText(),
        document.offsetAt(position),
        newName,
        scope(path),
      )) {
        const target = toDefinition(document.uri, entry)

        if (target) (changes[target.uri] ??= []).push(TextEdit.replace(target.range, entry.newText))
      }

      return { changes }
    }),
  )

  connection.onSignatureHelp(({ textDocument, position }) =>
    edit(textDocument, (document, compiler, path) =>
      compiler.signatureHelp(document.getText(), document.offsetAt(position), { filename: path }),
    ),
  )

  connection.onDocumentFormatting(({ textDocument }) =>
    edit(textDocument, (document, compiler, path) => {
      const source = document.getText()
      const { code, diagnostics } = compiler.format(source, { markup: markupFor(path) })

      if (diagnostics.length || code === source) return []

      return [
        TextEdit.replace(
          { start: document.positionAt(0), end: document.positionAt(source.length) },
          code,
        ),
      ]
    }),
  )
}
