import { writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import {
  CompletionRequest,
  DefinitionRequest,
  DocumentSymbolRequest,
  HoverRequest,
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
  it('keeps comptime decorators and typed markup available to the editor after expansion', async () => {
    const connection = connect()
    const library = `import { Component } from "rooklang/compiler"
class Text2D { text string = ""; size number = 12 }
export comptime dec scene(target Component) {
  const label = target.markup.element("text", Text2D)
  label.property("fontSize", "size")
  label.content((node, value) => quote { $node.text = String($value) })
}`

    const api = await open('scene.rk', library)

    writeFileSync(new URL(api.uri), library)

    const source = `import { scene } from "./scene.rk"
@scene
comp Label() { return <text fontSize={12}>ok</text> }`
    const doc = await open('scene-app.rk', source)
    const at = (name: string) => ({
      textDocument: { uri: doc.uri },
      position: doc.positionAt(source.lastIndexOf(name) + 2),
    })

    expect(await diagnostics(doc)).toEqual([])
    expect(await connection.sendRequest(HoverRequest.type, at('scene'))).toMatchObject({
      contents: { value: 'comptime dec scene(target Component)' },
    })
    expect(await connection.sendRequest(DefinitionRequest.type, at('scene'))).toMatchObject({
      uri: new URL('./scene.rk', doc.uri).href,
      range: { start: { line: 2, character: 20 } },
    })
    expect(await connection.sendRequest(HoverRequest.type, at('fontSize'))).toMatchObject({
      contents: { value: 'fontSize number' },
    })

    const tags = await connection.sendRequest(CompletionRequest.type, at('<text'))

    expect(tags).toContainEqual(expect.objectContaining({ label: 'text' }))
    expect(tags).not.toContainEqual(expect.objectContaining({ label: 'div' }))

    const completions = await connection.sendRequest(CompletionRequest.type, at('scene'))

    expect(completions).toContainEqual(expect.objectContaining({ label: 'scene' }))

    const outline = await connection.sendRequest(DocumentSymbolRequest.type, {
      textDocument: { uri: api.uri },
    })

    expect(outline).toContainEqual(
      expect.objectContaining({ name: 'scene', detail: 'comptime dec' }),
    )
    for (const name of ['Component', 'element']) {
      const items = await connection.sendRequest(CompletionRequest.type, {
        textDocument: { uri: api.uri },
        position: api.positionAt(library.indexOf(name) + 2),
      })

      expect(items).toContainEqual(expect.objectContaining({ label: name }))
    }
  })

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
