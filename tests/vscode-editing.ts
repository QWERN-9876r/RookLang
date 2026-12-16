import { writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import {
  DidChangeWatchedFilesNotification,
  DocumentFormattingRequest,
  FileChangeType,
  ReferencesRequest,
  RenameRequest,
  SignatureHelpRequest,
  type Diagnostic,
  type ProtocolConnection,
} from 'vscode-languageserver/node'
import { TextDocument } from 'vscode-languageserver-textdocument'

export function editingTests(
  connect: () => ProtocolConnection,
  open: (file: string, source: string) => Promise<TextDocument>,
  diagnostics: (document: TextDocument) => Promise<Diagnostic[]>,
): void {
  it('finds references, renames, shows call parameters and formats open documents', async () => {
    const connection = connect()
    const source = 'func double(n number) number { return n*2 }\nconsole.log(double(3))'
    const doc = await open('editing.rk', source)
    const textDocument = { uri: doc.uri }
    const position = doc.positionAt(source.lastIndexOf('double'))

    const refs = await connection.sendRequest(ReferencesRequest.type, {
      textDocument,
      position,
      context: { includeDeclaration: false },
    })

    expect(refs?.map((ref) => ref.range.start)).toEqual([position])

    const edit = await connection.sendRequest(RenameRequest.type, {
      textDocument,
      position,
      newName: 'twice',
    })

    expect(TextDocument.applyEdits(doc, edit?.changes?.[doc.uri] ?? [])).toBe(
      source.replaceAll('double', 'twice'),
    )

    const signature = await connection.sendRequest(SignatureHelpRequest.type, {
      textDocument,
      position: doc.positionAt(source.lastIndexOf('3')),
    })

    expect(signature?.signatures[0]?.label).toBe('func double(n number) number')

    const edits = await connection.sendRequest(DocumentFormattingRequest.type, {
      textDocument,
      options: { tabSize: 2, insertSpaces: false },
    })

    expect(TextDocument.applyEdits(doc, edits ?? [])).toBe(source.replace('n*2', 'n * 2') + '\n')
  })

  it('rechecks open Rook code when an imported declaration is saved', async () => {
    const doc = await open(
      'types-refresh.rk',
      'import { value } from "./types-refresh.js"\nconst n number = value',
    )
    const declaration = new URL('./types-refresh.d.ts', doc.uri)

    expect(await diagnostics(doc)).toEqual([])
    writeFileSync(declaration, 'export declare const value: string')
    await connect().sendNotification(DidChangeWatchedFilesNotification.type, {
      changes: [{ uri: declaration.href, type: FileChangeType.Created }],
    })
    await vi.waitFor(
      async () =>
        expect((await diagnostics(doc)).map(({ message }) => message)).toEqual([
          'cannot use string as number',
        ]),
      { timeout: 10_000 },
    )
  })
}
