import type { ModuleExports } from './context.ts'
import {
  ANY,
  STRING,
  VOID,
  arrayOf,
  func,
  method,
  property,
  type Member,
  type ObjectType,
  type Type,
} from './types.ts'

function record(name: string, fields: Record<string, Member>): ObjectType {
  for (const field of Object.values(fields)) field.readonly = true

  return { kind: 'object', name, call: null, members: new Map(Object.entries(fields)) }
}

const code: Type = { kind: 'code', type: VOID }
const parameter = record('Parameter', {
  name: property(STRING),
  type: property(STRING),
  value: property({ kind: 'code', type: ANY }),
})
const hook = method(func([func([{ kind: 'code', type: ANY }], [code])], []))
const state = record('State', {
  name: property(STRING),
  type: property(STRING),
  onInit: hook,
  onWrite: hook,
  onChange: hook,
  afterUpdate: hook,
})
const diagnostics = record('Diagnostics', {
  error: method(func([STRING], [])),
  warning: method(func([STRING], [])),
})
const common = {
  name: property(STRING),
  diagnostics: property(diagnostics),
  before: method(func([code], [])),
}

export const functionTarget = record('Function', {
  ...common,
  params: property(arrayOf(parameter)),
  result: property(STRING),
  replace: method(func([{ kind: 'code', type: ANY }], [])),
})

function operation(arity: number, result: Type = VOID): Member {
  const argument: Type = { kind: 'code', type: ANY }

  return method(
    func([func(Array<Type>(arity).fill(argument), [{ kind: 'code', type: result }])], []),
  )
}

const element = record('ElementSchema', {
  content: operation(2),
  property: method(func([STRING, STRING], [])),
  event: method(func([STRING, ANY], [])),
  children: method(func([ANY], [])),
})
const markup = record('Markup', {
  create: operation(1, ANY),
  text: operation(1, ANY),
  updateText: operation(2),
  append: operation(2),
  remove: operation(2),
  event: operation(3),
  destroy: operation(1),
  element: method(func([STRING, ANY], [element])),
  result: method(func([ANY], [])),
  children: method(func([ANY], [])),
})

export const componentTarget = record('Component', {
  ...common,
  props: property(arrayOf(parameter)),
  markup: property(markup),
  states: property(arrayOf(state)),
})

export function compilerExports(): ModuleExports {
  return {
    values: new Map(),
    types: new Map([
      ['Function', functionTarget],
      ['Component', componentTarget],
      ['Parameter', parameter],
      ['Diagnostics', diagnostics],
      ['State', state],
      ['Markup', markup],
      ['ElementSchema', element],
    ]),
  }
}
