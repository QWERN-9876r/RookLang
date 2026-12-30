import type * as ast from '../ast.ts'
import {
  isAssignable,
  isSubclass,
  UNKNOWN,
  nonNull,
  typeToString,
  type Type,
} from '../checker/types.ts'
import { isUntyped } from '../checker/helpers.ts'

// Each application owns its schema. Constructor references are compiler values, never JS objects.
export interface Constructor {
  name: string
  type: Type
  local: boolean
  runtime?: string
}

export type Operation = ast.BlockStatement | ast.Expression

export interface ElementSchema {
  content?: Operation
  node: Constructor
  properties: Map<string, string>
  events: Map<string, Constructor>
  children?: Constructor
}

export interface MarkupSchema {
  imports?: Map<string, { source: ast.StringLiteral; exported: string }>
  create?: Operation
  text?: Operation
  updateText?: Operation
  append?: Operation
  remove?: Operation
  event?: Operation
  destroy?: Operation
  elements: Map<string, ElementSchema>
  result?: Constructor
  children?: Constructor
}

const schemas = new WeakMap<ast.ComponentDeclaration, MarkupSchema>()

export function schemaOf(
  component: ast.ComponentDeclaration | undefined,
): MarkupSchema | undefined {
  return component && schemas.get(component)
}

export function setSchema(component: ast.ComponentDeclaration, schema: MarkupSchema): void {
  schemas.set(component, schema)
}

export function nodeType(ref: Constructor, lookup: (name: string) => Type | undefined): Type {
  const type = ref.local ? (lookup(ref.name) ?? ref.type) : ref.type

  if (type.kind === 'classValue') return type.info.instance
  if (type.kind === 'object' && type.construct) return type.construct.results[0] ?? UNKNOWN

  return UNKNOWN
}

export function acceptsNode(value: Type, expected: Type): boolean {
  if (value.kind === 'null' || isUntyped(value)) return true
  if (value.kind === 'nullable') return acceptsNode(value.type, expected)
  if (value.kind === 'array') return acceptsNode(value.element, expected)
  if (value.kind === 'union') return value.types.every((type) => acceptsNode(type, expected))
  if (value.kind === 'class' && expected.kind === 'class')
    return isSubclass(value.info, expected.info)

  return isAssignable(value, expected)
}

export function resultError(
  schema: MarkupSchema,
  type: Type,
  lookup: (name: string) => Type | undefined,
): string | undefined {
  const expected = schema.result && nodeType(schema.result, lookup)

  if (expected && (type.kind === 'array' || !acceptsNode(type, expected)))
    return 'expected component result ' + typeToString(expected) + ', got ' + typeToString(type)
  if (
    !expected &&
    type.kind !== 'null' &&
    !isUntyped(type) &&
    nonNull(type).kind !== 'class' &&
    nonNull(type).kind !== 'object'
  )
    return 'return a registered element or null'

  return undefined
}
