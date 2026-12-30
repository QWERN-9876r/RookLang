import type * as ast from '../ast.ts'
import type { DecoratorInfo } from './context.ts'
import type { SymbolDeclaration } from './navigation-locations.ts'
import { typeToString, type FunctionType, type Type } from './types.ts'

export interface SymbolAt {
  name: ast.Identifier
  detail?: string
  declaration?: ast.Identifier
  declarationNode?: SymbolDeclaration
  signature?: FunctionType
  space?: 'value' | 'type' | 'decorator'
}

export type SymbolReference = Pick<SymbolAt, 'name' | 'space'> & { declaration: ast.Identifier }

export interface Selection {
  name: ast.Identifier
  detail?: () => Type | string | null | undefined
  declaration?: ast.Identifier
  space?: SymbolAt['space']
}

export function describe(type: Type | null | undefined): string | undefined {
  return type && type.kind !== 'unknown' ? typeToString(type) : undefined
}

export function decoratorType(info: DecoratorInfo): string {
  const params = info.node.params.map(
    ({ name }, i) => `${name.name} ${typeToString(info.params[i] ?? { kind: 'unknown' })}`,
  )

  return `dec ${info.node.name.name}(${params.join(', ')})`
}

export function publicMemberName(
  decorator: ast.DecoratorDeclaration,
  name: string,
): ast.Identifier | undefined {
  const param = decorator.params.find((each) => each.property && each.name.name === name)

  if (param) return param.name

  for (const statement of decorator.body.body) {
    if (
      statement.kind === 'FuncDeclaration' &&
      statement.isPublic &&
      statement.name.name === name
    ) {
      return statement.name
    }

    if (statement.kind === 'VariableDeclaration' && statement.isPublic) {
      const member = statement.names.find((each) => each.name === name)

      if (member) return member
    }
  }

  return undefined
}
