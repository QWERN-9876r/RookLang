import type * as ast from '../ast.ts'
import { fail, isCallback, isCode, isHandle, type Handle, type Value } from '../comptime-values.ts'
import {
  setSchema,
  type Constructor,
  type ElementSchema,
  type MarkupSchema,
  type Operation,
} from './schema.ts'

function constructorOf(value: Value | undefined, at: ast.Node): Constructor {
  if (value === undefined || !isHandle(value) || !value.constructorRef)
    return fail(at, 'pass a typed class constructor to the markup API')

  return value.constructorRef
}

function nameOf(value: Value | undefined, at: ast.Node): string {
  if (typeof value !== 'string' || !/^[a-zA-Z_][\w-]*$/.test(value))
    return fail(at, 'give a valid markup name')

  return value
}

function operation(args: Value[], at: ast.Node, arity: number): Operation {
  const callback = args[0]

  if (callback === undefined || !isCallback(callback))
    return fail(at, 'pass a callback returning quoted code')

  const result = callback.expand(
    ...Array.from({ length: arity }, (_, i) => ({
      code: { kind: 'Identifier' as const, name: '$$operand' + i, start: at.start, end: at.end },
    })),
  )

  if (!isCode(result)) return fail(at, 'return quoted code from the markup callback')

  return result.code
}

function elementHandle(element: ElementSchema): Handle {
  return {
    fields: new Map(),
    invoke(method, args, at) {
      if (method === 'content') {
        if (element.content) fail(at, 'declare the content operation only once')
        element.content = operation(args, at, 2)

        return
      }

      if (method === 'children') {
        if (element.children) fail(at, 'declare the child type only once')
        element.children = constructorOf(args[0], at)

        return
      }

      const name = nameOf(args[0], at)

      if (element.properties.has(name) || element.events.has(name))
        fail(at, 'declare each attribute only once: ' + name)
      if (method === 'property') {
        const path = args[1]

        if (typeof path !== 'string' || !/^[a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)*$/.test(path))
          fail(at, 'give a property path such as style.fontSize')
        element.properties.set(name, path)
      } else if (method === 'event') {
        if (!/^on[A-Z]/.test(name)) fail(at, 'use an event attribute such as onTap')
        element.events.set(name, constructorOf(args[1], at))
      } else fail(at, 'use a supported markup operation')
    },
  }
}

export function markupHandle(
  target?: ast.ComponentDeclaration,
  schema: MarkupSchema = { elements: new Map() },
): Handle {
  return {
    fields: new Map(),
    invoke(method, args, at) {
      if (target) setSchema(target, schema)
      if (method === 'result' || method === 'children') {
        if (schema[method]) fail(at, 'declare the ' + method + ' type only once')
        schema[method] = constructorOf(args[0], at)

        return
      }

      if (
        method === 'create' ||
        method === 'text' ||
        method === 'updateText' ||
        method === 'append' ||
        method === 'remove' ||
        method === 'event' ||
        method === 'destroy'
      ) {
        if (schema[method]) fail(at, 'declare the ' + method + ' operation only once')

        const code = operation(
          args,
          at,
          method === 'event'
            ? 3
            : method === 'create' || method === 'text' || method === 'destroy'
              ? 1
              : 2,
        )

        if ((method === 'create' || method === 'text') && code.kind === 'BlockStatement') {
          const value = code.body[0]

          if (value?.kind !== 'ExpressionStatement' || code.body.length !== 1)
            return fail(at, 'return a single quoted creation expression')
          schema[method] = value.expression
        } else schema[method] = code

        return
      }

      if (method !== 'element') fail(at, 'use a supported markup operation')

      const tag = nameOf(args[0], at)

      if (!/^[a-z]/.test(tag)) fail(at, 'start a custom tag with a lowercase letter')
      if (schema.elements.has(tag)) fail(at, 'register <' + tag + '> only once')

      const element: ElementSchema = {
        node: { ...constructorOf(args[1], at) },
        properties: new Map(),
        events: new Map(),
      }

      schema.elements.set(tag, element)

      return elementHandle(element)
    },
  }
}
