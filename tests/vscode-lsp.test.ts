import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  CodeActionKind,
  CodeActionRequest,
  CompletionRequest,
  createProtocolConnection,
  DefinitionRequest,
  DiagnosticSeverity,
  DiagnosticTag,
  DidChangeTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DocumentSymbolRequest,
  HoverRequest,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  SymbolKind,
  type Diagnostic,
  type ProtocolConnection,
  type PublishDiagnosticsParams,
} from 'vscode-languageserver/node'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { editingTests } from './vscode-editing.ts'
import { markupProject } from './project.ts'

const serverPath = fileURLToPath(new URL('../editors/vscode/src/server.mts', import.meta.url))

describe('VS Code language server over stdio', () => {
  const project = markupProject('rook-vscode-lsp-')
  const published = new Map<string, PublishDiagnosticsParams>()
  let connection: ProtocolConnection
  let server: ChildProcessWithoutNullStreams

  const uriOf = (file: string) => pathToFileURL(join(project, file)).href

  beforeAll(async () => {
    server = spawn(process.execPath, [serverPath, '--stdio'], { cwd: project })
    connection = createProtocolConnection(server.stdout, server.stdin)
    connection.onNotification(PublishDiagnosticsNotification.type, (params) => {
      published.set(params.uri, params)
    })
    connection.listen()

    const { capabilities } = await connection.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri: pathToFileURL(project).href,
      capabilities: {
        textDocument: {
          publishDiagnostics: { versionSupport: true, dataSupport: true },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
      },
    })

    expect(capabilities).toMatchObject({
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      hoverProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: true,
      signatureHelpProvider: { triggerCharacters: ['(', ','] },
      documentFormattingProvider: true,
      documentSymbolProvider: true,
    })
    expect(capabilities.completionProvider?.triggerCharacters).toEqual(
      expect.arrayContaining(['@', '"', "'"]),
    )
    await connection.sendNotification(InitializedNotification.type, {})
  })

  afterAll(async () => {
    connection?.dispose()
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close')

      server.kill()
      await closed
    }

    rmSync(project, { recursive: true, force: true })
  })

  async function open(file: string, text: string): Promise<TextDocument> {
    const document = TextDocument.create(uriOf(file), 'rook', 1, text)

    await connection.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri: document.uri, languageId: document.languageId, version: 1, text },
    })

    return document
  }

  function diagnostics({ uri }: TextDocument, version = 1): Promise<Diagnostic[]> {
    return vi.waitFor(
      () => {
        const result = published.get(uri)

        expect(result?.version).toBe(version)

        return result!.diagnostics
      },
      { timeout: 10_000 },
    )
  }

  function codeActions({ uri }: TextDocument, diagnostic: Diagnostic) {
    return connection.sendRequest(CodeActionRequest.type, {
      textDocument: { uri },
      range: diagnostic.range,
      context: { diagnostics: [diagnostic], only: [CodeActionKind.QuickFix] },
    })
  }

  editingTests(() => connection, open, diagnostics)

  it('lists document declarations with nested members and selects the name', async () => {
    const doc = await open(
      'outline.rk',
      `export type Size "sm" | "lg"
interface Model { title string }
class Counter {
    value number
    public constructor() {}
    read() number { return this.value }
}
dec visible() {}
@visible
comp Card() {
    state count = 0
    derived twice = count * 2
    return <div>{twice}</div>
}
func run() { const local = 1 }
const broken =`,
    )
    const outline = await connection.sendRequest(DocumentSymbolRequest.type, {
      textDocument: { uri: doc.uri },
    })

    expect(outline?.map(({ name }) => name)).toEqual([
      'Size',
      'Model',
      'Counter',
      'visible',
      'Card',
      'run',
    ])
    expect(outline?.[1]).toMatchObject({
      kind: SymbolKind.Interface,
      children: [expect.objectContaining({ name: 'title', kind: SymbolKind.Property })],
    })
    expect(outline?.[2]).toMatchObject({
      kind: SymbolKind.Class,
      children: [
        expect.objectContaining({ name: 'value', kind: SymbolKind.Property }),
        expect.objectContaining({
          name: 'constructor',
          kind: SymbolKind.Constructor,
          selectionRange: { start: { line: 4, character: 11 }, end: { line: 4, character: 22 } },
        }),
        expect.objectContaining({ name: 'read', kind: SymbolKind.Method }),
      ],
    })
    expect(outline?.[4]).toMatchObject({
      detail: 'comp',
      range: { start: { line: 8, character: 0 }, end: { line: 13, character: 1 } },
      selectionRange: { start: { line: 9, character: 5 }, end: { line: 9, character: 9 } },
      children: [
        expect.objectContaining({ name: 'count', detail: 'state', kind: SymbolKind.Variable }),
        expect.objectContaining({ name: 'twice', detail: 'derived', kind: SymbolKind.Constant }),
      ],
    })
    expect(outline?.[5]).not.toHaveProperty('children')
  })

  it('publishes versioned diagnostics, applies the tag and comparison fixes, and rejects stale fixes', async () => {
    const source = `const el = <p>hi</div>
const different = 1 !== 2`
    const doc = await open('errors.rk', source)
    const errors = await diagnostics(doc)

    expect(errors).toHaveLength(2)

    const mismatch = errors.find(({ code }) => code === 'mismatched-tag')

    expect(mismatch).toMatchObject({
      severity: DiagnosticSeverity.Error,
      relatedInformation: [
        {
          message: 'opening tag',
          location: {
            uri: doc.uri,
            range: { start: { line: 0, character: 11 }, end: { line: 0, character: 13 } },
          },
        },
      ],
      data: { version: 1 },
    })
    expect(errors).toContainEqual(expect.objectContaining({ code: 'strict-comparison' }))

    const edits = (await Promise.all(errors.map((error) => codeActions(doc, error)))).flatMap(
      (actions) => {
        expect(actions).toEqual([
          expect.objectContaining({ kind: CodeActionKind.QuickFix, isPreferred: true }),
        ])

        return (actions ?? []).flatMap((action) =>
          'edit' in action ? (action.edit?.changes?.[doc.uri] ?? []) : [],
        )
      },
    )
    const fixed = TextDocument.applyEdits(doc, edits)

    expect(fixed).toBe('const el = <p>hi</p>\nconst different = 1 != 2')
    await connection.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri: doc.uri, version: 2 },
      contentChanges: [{ text: fixed }],
    })
    expect(await diagnostics(doc, 2)).toEqual([])
    for (const error of errors) expect(await codeActions(doc, error)).toEqual([])

    const generic = await open('generic.rk', 'func makeOne<T any>() T { return make(T) }')

    expect(await diagnostics(generic)).toEqual([
      expect.objectContaining({
        code: 'unused-generic-function',
        severity: DiagnosticSeverity.Warning,
        tags: [DiagnosticTag.Unnecessary],
      }),
    ])
  }, 20_000)

  it('completes a decorator and fixes a missing decorator import', async () => {
    writeFileSync(join(project, 'decorators.rk'), 'export dec tracked() {}\n')

    const source = '@tracked\ncomp App() { return <div /> }'
    const partial = await open('partial.rk', source.replace('tracked', 'traced'))
    const items = await connection.sendRequest(CompletionRequest.type, {
      textDocument: { uri: partial.uri },
      position: partial.positionAt(3),
    })

    expect(items).toContainEqual(
      expect.objectContaining({
        label: 'tracked',
        textEdit: {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 7 } },
          newText: 'tracked',
        },
        additionalTextEdits: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: 'import { tracked } from "./decorators.rk"\n\n',
          },
        ],
      }),
    )

    const doc = await open('decorated.rk', source)
    const [error] = await diagnostics(doc)

    expect(error?.message).toBe('unknown decorator @tracked')

    const [fix] = (await codeActions(doc, error!)) ?? []

    expect(fix).toMatchObject({
      title: 'Add import { tracked } from "./decorators.rk"',
      isPreferred: true,
    })

    const edits = fix && 'edit' in fix ? (fix.edit?.changes?.[doc.uri] ?? []) : []

    await connection.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri: doc.uri, version: 2 },
      contentChanges: [{ text: TextDocument.applyEdits(doc, edits) }],
    })
    expect(await diagnostics(doc, 2)).toEqual([])
  }, 20_000)

  it.each([
    ['addEventListener', 'keydown', 'KeyboardEvent', 'event.key', 'AddEventListenerOptions'],
    ['removeEventListener', 'click', 'PointerEvent', 'event.clientX', 'EventListenerOptions'],
  ])(
    'completes event names and shows the resolved signature for %s',
    async (method, event, type, member, options) => {
      const source = `window.${method}("${event}", event => console.log(${member}))`
      const doc = await open(`${method}.rk`, source)
      const textDocument = { uri: doc.uri }
      const quote = source.indexOf('"') + 1

      expect(await diagnostics(doc)).toEqual([])
      expect(
        await connection.sendRequest(CompletionRequest.type, {
          textDocument,
          position: doc.positionAt(quote + 2),
        }),
      ).toContainEqual(
        expect.objectContaining({
          label: event,
          detail: type,
          textEdit: {
            range: { start: doc.positionAt(quote), end: doc.positionAt(quote + event.length) },
            newText: event,
          },
        }),
      )
      expect(
        await connection.sendRequest(HoverRequest.type, {
          textDocument,
          position: doc.positionAt(source.indexOf(method)),
        }),
      ).toMatchObject({
        contents: {
          language: 'rook',
          value: `${method} func("${event}", func(${type}), ?(${options} | bool))`,
        },
      })
    },
  )

  it('inserts quotes when an event is selected in an empty argument', async () => {
    const source = 'window.addEventListener()'
    const doc = await open('empty-listener.rk', source)
    const position = doc.positionAt(source.indexOf(')'))
    const items = await connection.sendRequest(CompletionRequest.type, {
      textDocument: { uri: doc.uri },
      position,
    })

    expect(items).toContainEqual(
      expect.objectContaining({
        label: 'keydown',
        textEdit: { range: { start: position, end: position }, newText: '"keydown"' },
      }),
    )
  })

  it('shows a generic type once and accepts stores', async () => {
    const source = `interface Product { title string }
store Catalog() { public state products Product[] = [] }
func receive(input ReadableStream<Product>) { console.log(input, Catalog().products) }`
    const doc = await open('streams.rk', source)

    expect(await diagnostics(doc)).toEqual([])
    for (const [name, value] of [
      ['ReadableStream', 'ReadableStream<Product>'],
      ['input', 'input ReadableStream<Product>'],
    ] as const) {
      expect(
        await connection.sendRequest(HoverRequest.type, {
          textDocument: { uri: doc.uri },
          position: doc.positionAt(source.indexOf(name) + 1),
        }),
      ).toMatchObject({ contents: { language: 'rook', value } })
    }
  })

  it('shows imported declaration signatures and jumps to the original declaration through a re-export', async () => {
    const leaf =
      'export interface Item { title string }\nexport comp Label(item Item) { return <span>{item.title}</span> }\n'

    writeFileSync(join(project, 'label.rk'), leaf)
    writeFileSync(join(project, 'ui.rk'), 'export { Label, Item } from "./label.rk"\n')

    const source =
      'import { Label, Item } from "./ui.rk"\nconst item Item = { title: "Hi" }\nconst label = <Label item={item} />'
    const doc = await open('view.rk', source)
    const textDocument = { uri: doc.uri }
    const label = doc.positionAt(source.lastIndexOf('Label'))
    const item = doc.positionAt(source.lastIndexOf('Item'))

    expect(
      await connection.sendRequest(HoverRequest.type, { textDocument, position: label }),
    ).toMatchObject({
      contents: { language: 'rook', value: 'comp Label(item Item)' },
    })
    expect(
      await connection.sendRequest(HoverRequest.type, { textDocument, position: item }),
    ).toMatchObject({
      contents: { language: 'rook', value: 'interface Item' },
    })
    expect(
      await connection.sendRequest(DefinitionRequest.type, { textDocument, position: label }),
    ).toEqual({
      uri: uriOf('label.rk'),
      range: { start: { line: 1, character: 12 }, end: { line: 1, character: 17 } },
    })
  })
})
