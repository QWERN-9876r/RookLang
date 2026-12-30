import { SymbolKind, type DocumentSymbol } from 'vscode-languageserver/node'
import type { TextDocument } from 'vscode-languageserver-textdocument'
import type * as ast from '../../../src/compiler/ast.ts'
import { markupFor } from '../../../src/project/config.ts'
import { parse } from '../../../src/compiler/parser/parser.ts'

type Declaration = ast.Statement | ast.ClassMember | ast.TypeMember

export function documentSymbols(document: TextDocument, filename?: string): DocumentSymbol[] {
  const { program, tokens } = parse(document.getText(), {
    markup: filename === undefined || markupFor(filename),
    preserveHooks: true,
  })
  const range = ({ start, end }: ast.NodeBase) => ({
    start: document.positionAt(start),
    end: document.positionAt(end),
  })
  const symbol = (
    node: ast.NodeBase,
    name: ast.Identifier,
    kind: SymbolKind,
    detail?: string,
    children?: DocumentSymbol[],
  ): DocumentSymbol => ({
    name: name.name,
    kind,
    range: range(node),
    selectionRange: range(name),
    ...(detail && { detail }),
    ...(children?.length && { children }),
  })

  function declaration(node: Declaration): DocumentSymbol[] {
    switch (node.kind) {
      case 'FuncDeclaration':
        return [
          symbol(node, node.name, SymbolKind.Function, node.comptime ? 'comptime func' : undefined),
        ]

      case 'ClassDeclaration':
        return [
          symbol(node, node.name, SymbolKind.Class, undefined, node.members.flatMap(declaration)),
        ]

      case 'InterfaceDeclaration':
        return [
          symbol(
            node,
            node.name,
            SymbolKind.Interface,
            undefined,
            node.members.flatMap(declaration),
          ),
        ]

      case 'TypeAliasDeclaration': {
        const children =
          node.type.kind === 'ObjectType' ? node.type.members.flatMap(declaration) : []

        return [symbol(node, node.name, SymbolKind.TypeParameter, 'type', children)]
      }

      case 'StoreDeclaration':
        return [
          symbol(node, node.name, SymbolKind.Class, 'store', node.body.body.flatMap(declaration)),
        ]

      case 'HookDeclaration':
        return [
          symbol(node, node.name, SymbolKind.Function, 'hook', node.body.body.flatMap(declaration)),
        ]

      case 'ComponentDeclaration':
      case 'DecoratorDeclaration':
        return [
          symbol(
            node,
            node.name,
            node.kind === 'ComponentDeclaration' ? SymbolKind.Class : SymbolKind.Function,
            node.kind === 'ComponentDeclaration' ? 'comp' : node.comptime ? 'comptime dec' : 'dec',
            node.body.body.flatMap(declaration),
          ),
        ]

      case 'MethodDeclaration':
      case 'MethodSignature':
        return [symbol(node, node.name, SymbolKind.Method)]

      case 'FieldDeclaration':
      case 'PropertySignature':
        return [symbol(node, node.name, SymbolKind.Property)]

      case 'ConstructorDeclaration': {
        const name = tokens.find(
          (token) =>
            token.start >= node.start &&
            token.end <= node.body.start &&
            token.text === 'constructor',
        )

        return name
          ? [
              symbol(
                node,
                { kind: 'Identifier', name: name.text, start: name.start, end: name.end },
                SymbolKind.Constructor,
              ),
            ]
          : []
      }

      case 'VariableDeclaration':
        return node.names
          .filter((name) => name.name !== '_')
          .map((name) =>
            symbol(
              node,
              name,
              node.keyword === 'const' || node.keyword === 'derived'
                ? SymbolKind.Constant
                : SymbolKind.Variable,
              node.keyword,
            ),
          )

      default:
        return []
    }
  }

  return program.body.flatMap(declaration)
}
