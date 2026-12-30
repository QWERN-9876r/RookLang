import type * as ast from './ast.ts'
import { markupHandle } from './markup/registration.ts'
import { forEachChild } from './ast/walk.ts'
import { rootName, writeTargets } from './codegen/mutations.ts'
import { fail, isCallback, isCode, type Handle, type Value } from './comptime-values.ts'
import type { CheckResult } from './checker/context.ts'
import { typeToString } from './checker/types.ts'
import type { Diagnostic } from './diagnostics.ts'

export type Target = ast.FuncDeclaration | ast.ComponentDeclaration

export function targetApi(target: Target, checked: CheckResult) {
  const before: ast.Statement[] = []
  const markup = target.kind === 'ComponentDeclaration' ? markupHandle(target) : null
  const hooks = new Map<ast.VariableDeclaration, ast.FuncDeclaration[]>()
  let replacement: ast.ReturnStatement | undefined
  let replacedAt: ast.DecoratorUse | undefined
  const signature = checked.declarations.values.get(target.name.name)
  const params = target.params.map((param, i): Handle => {
    const type = signature?.kind === 'function' ? signature.params[i] : undefined

    return {
      fields: new Map<string, Value>([
        ['name', param.name.name],
        [
          'type',
          type
            ? typeToString(type)
            : param.type?.kind === 'TypeReference'
              ? param.type.name.name
              : 'unknown',
        ],
        ['value', { code: { ...param.name } }],
      ]),
    }
  })

  function handle(use: ast.DecoratorUse): Handle {
    const diagnostics: Handle = {
      fields: new Map(),
      invoke(method, args, at) {
        const message = args[0]

        if (typeof message !== 'string' || !['warning', 'error'].includes(method)) fail(at)

        const list = method === 'error' ? checked.diagnostics : checked.warnings

        list.push({
          start: use.start,
          end: use.end,
          message,
          related: [
            { start: target.name.start, end: target.name.end, message: 'decorated declaration' },
          ],
        })
      },
    }
    const fields = new Map<string, Value>([
      ['name', target.name.name],
      ['diagnostics', diagnostics],
      [target.kind === 'FuncDeclaration' ? 'params' : 'props', params],
    ])

    if (target.kind === 'ComponentDeclaration') {
      const states: Handle[] = []

      for (const statement of target.body.body) {
        if (statement.kind !== 'VariableDeclaration' || statement.keyword !== 'state') continue
        for (const [index, name] of statement.names.entries()) {
          if (name.name === '_') continue

          const value = statement.values[index]
          const type = value && checked.types.get(value)

          states.push({
            invoke(phase, args, at) {
              const callback = args[0]

              if (callback === undefined || !isCallback(callback))
                fail(at, 'pass a callback that returns quoted code')
              if (
                phase !== 'onInit' &&
                phase !== 'onWrite' &&
                phase !== 'onChange' &&
                phase !== 'afterUpdate'
              )
                fail(at)

              const result = callback.expand({ code: { ...name } })

              if (!isCode(result)) fail(at, 'return quoted code from the state callback')

              const code = result.code
              const span = { start: use.start, end: use.end }
              const body: ast.BlockStatement =
                code.kind === 'BlockStatement'
                  ? code
                  : {
                      kind: 'BlockStatement',
                      ...span,
                      body: [{ kind: 'ExpressionStatement', expression: code, ...span }],
                    }
              const list = hooks.get(statement) ?? []

              list.push({
                kind: 'FuncDeclaration',
                name: {
                  kind: 'Identifier',
                  name: '$$stateHook' + name.start + '_' + list.length,
                  ...span,
                },
                isPublic: false,
                exported: false,
                params: [],
                results: [],
                typeParams: [],
                body,
                ...span,
                stateHook: { name: name.name, phase },
              })
              hooks.set(statement, list)
            },
            fields: new Map<string, Value>([
              ['name', name.name],
              ['type', type ? typeToString(type) : 'unknown'],
            ]),
          })
        }
      }

      fields.set('states', states)
      if (markup) fields.set('markup', markup)
    }

    if (signature?.kind === 'function')
      fields.set('result', signature.results.map(typeToString).join(', ') || 'void')

    return {
      fields,
      invoke(method, args, at) {
        const value = args[0]

        if (value === undefined || !isCode(value)) fail(at, 'pass quoted code to the compiler API')

        const code = value.code

        if (method === 'before') {
          before.push(
            code.kind === 'BlockStatement'
              ? code
              : { kind: 'ExpressionStatement', expression: code, start: use.start, end: use.end },
          )
        } else if (method === 'replace' && target.kind === 'FuncDeclaration') {
          if (replacedAt) {
            const conflict: Diagnostic = {
              start: use.start,
              end: use.end,
              message: 'only one decorator can replace a function body',
              related: [
                { start: replacedAt.start, end: replacedAt.end, message: 'first replacement here' },
              ],
            }

            checked.diagnostics.push(conflict)

            return
          }

          if (code.kind === 'BlockStatement')
            fail(at, 'replace a function body with a quoted result expression')
          replacedAt = use
          replacement = { kind: 'ReturnStatement', values: [code], start: use.start, end: use.end }
        } else fail(at, 'use a supported compiler API operation')
      },
    }
  }

  function finish(): void {
    target.body = {
      ...target.body,
      body: [
        ...before,
        ...(replacement
          ? [replacement]
          : target.body.body.flatMap<ast.Statement>((node) =>
              node.kind === 'VariableDeclaration' ? [node, ...(hooks.get(node) ?? [])] : [node],
            )),
      ],
    }
  }

  return { handle, finish }
}

export function validateStateHooks(target: Target, checked: CheckResult): void {
  if (target.kind !== 'ComponentDeclaration') return

  const states = new Set<string>()

  for (const node of target.body.body) {
    if (node.kind === 'VariableDeclaration' && node.keyword === 'state') {
      for (const name of node.names) states.add(name.name)
    }
  }

  for (const node of target.body.body) {
    if (node.kind !== 'FuncDeclaration' || !node.stateHook) continue

    const visit = (part: ast.Node): void => {
      if (part.kind === 'BlockStatement') {
        for (const statement of part.body) {
          for (const written of writeTargets(statement, (expr) => checked.types.get(expr))) {
            if (states.has(rootName(written) ?? ''))
              checked.diagnostics.push({
                start: node.start,
                end: node.end,
                message: 'do not write component state from a state hook',
              })
          }
        }
      }

      forEachChild(part, visit)
    }

    visit(node.body)
  }
}
