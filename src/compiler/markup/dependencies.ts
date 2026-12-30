import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { decoratedName, moduleNamesOf } from '../analysis/decorators.ts'
import { collectValueNames } from '../analysis/names.ts'
import type { CompilerDecorator } from '../checker/context.ts'
import { schemaOf } from './schema.ts'

// A decorator lives only in the checker. Its generated code may still refer to values of its module.
export function linkMarkup(
  component: ast.ComponentDeclaration,
  extension: CompilerDecorator,
  source: ast.StringLiteral,
  alias: string,
): void {
  const schema = schemaOf(component)

  if (!schema) return

  const names = new Set(moduleNamesOf(extension.node, extension.program))
  const imports = (schema.imports ??= new Map<
    string,
    { source: ast.StringLiteral; exported: string }
  >())
  const bind = (name: string) => {
    const local = decoratedName(alias, name)

    imports.set(local, { source, exported: decoratedName(extension.node.name.name, name) })

    return local
  }

  for (const element of schema.elements.values()) {
    if (!element.node.local && names.has(element.node.name) && !element.node.runtime)
      element.node.runtime = bind(element.node.name)
  }

  const visit = (node: ast.Node) => {
    if (node.kind === 'Identifier' && names.has(node.name)) node.name = bind(node.name)
    if (node.kind === 'MemberExpression') visit(node.object)
    else forEachChild(node, visit)
  }

  for (const code of [
    schema.create,
    schema.text,
    schema.updateText,
    schema.append,
    schema.remove,
    schema.destroy,
    schema.event,
    ...Array.from(schema.elements.values(), (element) => element.content),
  ]) {
    if (code) visit(code)
  }
}

export function markupNames(component: ast.ComponentDeclaration, names: Set<string>): void {
  const schema = schemaOf(component)

  if (!schema) return

  if (!schema.elements.size) {
    for (const operation of [
      schema.create,
      schema.text,
      schema.updateText,
      schema.append,
      schema.remove,
      schema.event,
      schema.destroy,
    ])
      if (operation) collectValueNames(operation, names)

    return
  }

  const visit = (node: ast.Node) => {
    if (node.kind === 'ElementExpression' && node.tag) {
      const element = schema.elements.get(node.tag.name)

      if (element) {
        if (schema.create) collectValueNames(schema.create, names)
        else names.add(element.node.runtime ?? element.node.name)
        if (element.content && node.children.length) collectValueNames(element.content, names)
        if (schema.event && node.attributes.length) collectValueNames(schema.event, names)
        if (schema.append && node.children.length) collectValueNames(schema.append, names)
        if (schema.remove && node.children.length) collectValueNames(schema.remove, names)
        if (schema.destroy) collectValueNames(schema.destroy, names)
      }
    }

    forEachChild(node, visit)
  }

  visit(component.body)
}

export function markupExports(program: ast.Program, extensions?: Map<string, CompilerDecorator>) {
  const exports = new Map<string, string>()

  for (const extension of extensions?.values() ?? []) {
    if (
      extension.signature.params[0]?.kind !== 'object' ||
      extension.signature.params[0].name !== 'Component'
    )
      continue
    if (!extension.program.body.some((node) => program.body.includes(node))) continue

    for (const name of moduleNamesOf(extension.node, extension.program)) {
      if (
        program.body.some(
          (node) =>
            ((node.kind === 'ClassDeclaration' || node.kind === 'FuncDeclaration') &&
              node.name.name === name) ||
            (node.kind === 'ImportDeclaration' &&
              node.namedImports.some((spec) => spec.local.name === name)),
        )
      )
        exports.set(decoratedName(extension.node.name.name, name), name)
    }
  }

  return exports
}
