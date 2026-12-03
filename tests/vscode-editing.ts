import { expect, it } from 'vitest'
import {
  DocumentFormattingRequest,
  ReferencesRequest,
  RenameRequest,
  SignatureHelpRequest,
  type ProtocolConnection,
} from 'vscode-languageserver/node'
import { TextDocument } from 'vscode-languageserver-textdocument'

export function editingTests(
  connect: () => ProtocolConnection,
  open: (file: string, source: string) => Promise<TextDocument>,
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
}
