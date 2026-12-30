import { parse } from '../parser/parser.ts'
import { check } from '../checker/checker.ts'
import { evaluator } from '../comptime.ts'
import { markupHandle } from './registration.ts'
import type { MarkupSchema } from './schema.ts'
import { DOM_SOURCE } from './dom-source.ts'

// Compile the same Rook decorator that packages can import. Only its immutable operation
// templates are shared. Component-specific registrations stay on their own declarations.
let cached: MarkupSchema | undefined

export function defaultDom(): MarkupSchema {
  if (cached) return cached

  const { program, diagnostics } = parse(DOM_SOURCE)
  const checked = check(program)
  const extension = checked.exports.comptimeDecorators?.get('dom')
  const problem = diagnostics[0] ?? checked.diagnostics[0]

  if (problem || !extension) throw new Error(problem?.message ?? 'missing default DOM decorator')

  const engine = evaluator(extension.program, extension.references, undefined, extension.types)
  const schema: MarkupSchema = { elements: new Map() }
  const target = { fields: new Map([['markup', markupHandle(undefined, schema)]]) }

  engine.apply(extension.node, target, [], engine.evaluate)
  cached = schema

  return schema
}
