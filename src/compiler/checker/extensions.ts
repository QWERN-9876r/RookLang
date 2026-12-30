import type * as ast from '../ast.ts'
import { linkMarkup } from '../markup/dependencies.ts'
import { evaluator } from '../comptime.ts'
import { targetApi, validateStateHooks, type Target } from '../extension-target.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { extensionEditor } from './extension-editor.ts'
import { componentTarget, functionTarget } from './compiler-api.ts'
import type { CheckOptions, CheckResult, CompilerDecorator } from './context.ts'
import { func, type FunctionType } from './types.ts'

type Check = (program: ast.Program, options: CheckOptions) => CheckResult
type Application = { target: Target; use: ast.DecoratorUse }

function isTarget(node: ast.Statement): node is Target {
  return node.kind === 'FuncDeclaration' || node.kind === 'ComponentDeclaration'
}

function definition(node: ast.DecoratorDeclaration, index: number): ast.FuncDeclaration {
  return {
    kind: 'FuncDeclaration',
    comptime: true,
    exported: false,
    isPublic: false,
    name: { ...node.name, name: '$$dec' + index },
    params: node.params,
    results: [],
    typeParams: [],
    body: node.body,
    start: node.start,
    end: node.end,
  }
}

export function checkExtensions(
  program: ast.Program,
  options: CheckOptions,
  check: Check,
): CheckResult {
  const local = new Map<string, ast.DecoratorDeclaration>()
  const origins = new Map<string, ast.StringLiteral>()
  const imported = new Map<string, CompilerDecorator>()
  const errors: Diagnostic[] = []
  const uses: Application[] = []
  const runtime: ast.Statement[] = []
  const definitions: ast.FuncDeclaration[] = []
  const reexported = new Map<string, CompilerDecorator>()
  let hasApi = false

  for (const statement of program.body) {
    if (statement.kind === 'DecoratorDeclaration' && statement.comptime) {
      if (local.has(statement.name.name))
        errors.push({ ...statement.name, message: 'declare each comptime decorator once' })
      local.set(statement.name.name, statement)
      definitions.push(definition(statement, definitions.length))
    }

    if (statement.kind === 'ImportDeclaration' && statement.source.value === 'rooklang/compiler')
      hasApi = true
  }

  const decorated = program.body.some((node) => isTarget(node) && node.decorators?.length)

  if (
    !local.size &&
    !hasApi &&
    !decorated &&
    !program.body.some(
      (n) =>
        options.importModule &&
        (n.kind === 'ExportFromDeclaration' ||
          (n.kind === 'ImportDeclaration' && n.namedImports.length)),
    )
  )
    return check(program, options)
  for (const statement of program.body) {
    if (statement.kind === 'DecoratorDeclaration' && statement.comptime) continue
    if (statement.kind === 'ExportFromDeclaration') {
      const found = options.importModule?.(statement.source.value)
      const extensions = found && 'exports' in found ? found.exports.comptimeDecorators : undefined

      if (extensions && statement.specifiers) {
        for (const { imported, local } of statement.specifiers) {
          const extension = extensions.get(imported.name)

          if (extension) reexported.set(local.name, extension)
        }

        const specifiers = statement.specifiers.filter(
          ({ imported }) => !extensions.has(imported.name),
        )

        if (specifiers.length) runtime.push({ ...statement, specifiers })
        continue
      }
    }

    if (statement.kind === 'ImportDeclaration') {
      if (statement.source.value === 'rooklang/compiler') continue

      const found = options.importModule?.(statement.source.value)
      const extensions = found && 'exports' in found ? found.exports.comptimeDecorators : undefined

      if (extensions?.size) {
        const namedImports = statement.namedImports.filter(({ local: alias, imported: name }) => {
          const extension = extensions.get(name.name)

          if (!extension) return true
          if (imported.has(alias.name) || local.has(alias.name))
            errors.push({ ...alias, message: 'use a unique comptime decorator name' })
          origins.set(alias.name, statement.source)
          imported.set(alias.name, extension)

          return false
        })

        if (namedImports.length || statement.defaultImport || statement.namespaceImport)
          runtime.push({ ...statement, namedImports })
        continue
      }
    }

    runtime.push(statement)
  }

  if (
    !local.size &&
    !hasApi &&
    !imported.size &&
    !reexported.size &&
    !program.body.some((n) => n.kind === 'FuncDeclaration' && n.decorators?.length)
  )
    return check(program, options)

  const body = runtime.map((statement) => {
    if (!isTarget(statement) || !statement.decorators?.length) return statement
    if (statement.kind === 'FuncDeclaration' && statement.comptime) {
      errors.push({
        ...statement.name,
        message: 'apply comptime decorators to runtime functions or components',
      })
    }

    const target = { ...statement, decorators: [] as ast.DecoratorUse[] }

    for (const use of statement.decorators) {
      if (local.has(use.name.name) || imported.has(use.name.name)) uses.push({ target, use })
      else if (target.kind === 'ComponentDeclaration') target.decorators.push(use)
      else
        errors.push({
          ...use.name,
          message: `decorators are written before a component, as in @${use.name.name} comp MainPage() { ... }`,
        })
    }

    return target
  })
  // Check extension bodies as functions in their own module, outside the runtime namespace.
  const source = {
    ...program,
    body: [
      ...program.body.filter(
        (n) => n.kind === 'ImportDeclaration' && n.source.value === 'rooklang/compiler',
      ),
      ...body,
      ...definitions,
    ],
  }
  const checked = check(source, { ...options, navigationAll: true, registeringMarkup: true })

  checked.diagnostics.push(...errors)

  const extensions = new Map(imported)

  for (const [index, node] of [...local.values()].entries()) {
    const signature = checked.declarations.values.get(definitions[index]!.name.name)

    if (signature?.kind !== 'function') continue

    const target = signature.params[0]

    if (target !== functionTarget && target !== componentTarget) {
      checked.diagnostics.push({
        ...node.name,
        message: 'declare the first parameter as Function or Component from rooklang/compiler',
      })
    }

    if (node.params.some((p) => p.rest || p.defaultValue))
      checked.diagnostics.push({
        ...node.name,
        message: 'use explicit parameters for a comptime decorator',
      })

    const extension = {
      node,
      signature,
      program: source,
      references: checked.references ?? [],
      errors: checked.diagnostics,
      types: checked.types,
    }

    extensions.set(node.name.name, extension)
    if (node.exported) {
      checked.exports.comptimeDecorators ??= new Map()
      checked.exports.comptimeDecorators.set(node.name.name, extension)
    }
  }

  const editor =
    options.completion || options.navigationAt !== undefined || options.navigationAll
      ? extensionEditor(program, options, extensions, checked)
      : undefined
  const args = new Map<ast.DecoratorUse, FunctionType>()

  for (const { target, use } of uses) {
    const extension = extensions.get(use.name.name)

    if (!extension) continue
    if (extension.errors.length) {
      if (imported.has(use.name.name))
        checked.diagnostics.push({
          ...use.name,
          message: 'fix the imported decorator: ' + extension.errors[0]!.message,
        })
      continue
    }

    const expected = target.kind === 'FuncDeclaration' ? functionTarget : componentTarget

    if (extension.signature.params[0] !== expected)
      checked.diagnostics.push({ ...use.name, message: 'use a decorator for ' + expected.name })
    if (use.arguments.length !== extension.signature.params.length - 1)
      checked.diagnostics.push({
        ...use,
        message:
          'expected ' +
          (extension.signature.params.length - 1) +
          ' decorator arguments, got ' +
          use.arguments.length,
      })
    args.set(use, func(extension.signature.params.slice(1), []))
  }

  if (checked.diagnostics.length) return checked

  let helpers: Set<ast.FuncDeclaration> | undefined

  if (args.size) {
    const argumentCheck = uses.some(({ use }) => use.arguments.length)
      ? check(source, {
          ...options,
          extensionArguments: args,
          navigationAll: true,
          registeringMarkup: true,
        })
      : checked

    if (argumentCheck.diagnostics.length) return argumentCheck

    const caller = evaluator(source, argumentCheck.references ?? [], undefined, argumentCheck.types)

    helpers = caller.helpers

    const evaluators = new Map<ast.Program, ReturnType<typeof evaluator>>([[source, caller]])
    const targets = new Map<Target, ReturnType<typeof targetApi>>()

    for (const { target, use } of uses) {
      const extension = extensions.get(use.name.name)!
      let engine = evaluators.get(extension.program)

      if (!engine) {
        engine = evaluator(
          extension.program,
          extension.references,
          undefined,
          extension.types,
          true,
        )
        evaluators.set(extension.program, engine)
      }

      const api = targets.get(target) ?? targetApi(target, checked)

      targets.set(target, api)
      try {
        engine.apply(extension.node, api.handle(use), use.arguments, caller.evaluate)

        const origin = origins.get(use.name.name)

        if (origin && target.kind === 'ComponentDeclaration')
          linkMarkup(target, extension, origin, use.name.name)
      } catch (error) {
        if (!(error instanceof Error)) throw error
        checked.diagnostics.push({
          start: use.start,
          end: use.end,
          message: error.message,
          related: [
            { start: target.name.start, end: target.name.end, message: 'decorated declaration' },
          ],
        })
      }
    }

    for (const api of targets.values()) api.finish()
  }

  if (checked.diagnostics.length) return checked

  // Check generated statements in their actual destination, including the declared return type.
  const expandedProgram = { ...program, body }
  const result = check(expandedProgram, { ...options, navigationAll: true })

  for (const statement of body) if (isTarget(statement)) validateStateHooks(statement, result)
  editor?.(result)
  result.expandedProgram = expandedProgram
  if (helpers) result.extensionHelpers = helpers
  for (const warning of checked.warnings) {
    if (
      !result.warnings.some(
        (item) => item.start === warning.start && item.message === warning.message,
      )
    )
      result.warnings.push(warning)
  }

  if (checked.exports.comptimeDecorators || reexported.size)
    result.exports.comptimeDecorators = new Map([
      ...reexported,
      ...(checked.exports.comptimeDecorators ?? []),
    ])

  return result
}
