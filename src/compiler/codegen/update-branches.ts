import type * as ast from '../ast.ts'

/**
 * A copy of an if/for/switch statement with statements added at the start of every branch or
 * loop body; `first` gets the position where they go.
 */
export function withFirst(
  node: ast.IfStatement | ast.ForStatement | ast.ForInStatement | ast.SwitchStatement,
  first: (position: number) => ast.Statement[],
): ast.Statement {
  const prepend = (body: readonly ast.Statement[], end: number) => [
    ...first(body[0]?.start ?? end),
    ...body,
  ]
  const block = (node: ast.BlockStatement): ast.BlockStatement => ({
    ...node,
    body: prepend(node.body, node.end - 1),
  })

  switch (node.kind) {
    case 'IfStatement': {
      const { alternate } = node

      return {
        ...node,
        consequent: block(node.consequent),
        alternate:
          alternate === null
            ? null
            : alternate.kind === 'IfStatement'
              ? (withFirst(alternate, first) as ast.IfStatement)
              : block(alternate),
      }
    }

    case 'ForStatement':
    case 'ForInStatement':
      return { ...node, body: block(node.body) }

    case 'SwitchStatement':
      return {
        ...node,
        cases: node.cases.map((switchCase) => ({
          ...switchCase,
          body: prepend(switchCase.body, switchCase.end),
        })),
      }
  }
}
