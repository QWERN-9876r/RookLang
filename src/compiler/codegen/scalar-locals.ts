import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { containsElement } from './analysis.ts'

type Read = ast.MemberExpression | ast.IndexExpression

interface ScalarLocal {
  declaration: ast.VariableDeclaration
  fields: Map<string, ast.Expression>
  length?: number
  reads: Map<Read, string>
}

// A JS property or variable initializer may give an anonymous function its observable name.
function canMoveInitializer(node: ast.Expression): boolean {
  while (node.kind === 'AsExpression' || node.kind === 'NonNullExpression') node = node.expression

  return node.kind !== 'ArrowFunction' && node.kind !== 'FuncExpression'
}

function literalFields(value: ast.Expression, plainArray: (node: ast.ArrayLiteral) => boolean) {
  if (value.kind !== 'ObjectLiteral' && value.kind !== 'ArrayLiteral') return null

  const fields = new Map<string, ast.Expression>()

  if (value.kind === 'ArrayLiteral') {
    if (!plainArray(value)) return null
    for (const [index, item] of value.elements.entries()) {
      if (item.kind === 'SpreadElement' || !canMoveInitializer(item)) return null
      fields.set(String(index), item)
    }

    return { fields, length: value.elements.length }
  }

  for (const property of value.properties) {
    if (property.kind !== 'Property' || property.method || !canMoveInitializer(property.value))
      return null

    const key = property.key.kind === 'Identifier' ? property.key.name : property.key.value

    if (key === '__proto__' || fields.has(key)) return null
    fields.set(key, property.value)
  }

  return { fields }
}

function keyOf(read: Read): string | null {
  if (read.optional) return null
  if (read.kind === 'MemberExpression') return read.property.name
  if (read.index.kind === 'StringLiteral') return read.index.value

  return read.index.kind === 'NumberLiteral' ? String(read.index.value) : null
}

function usesReference(read: Read, parent: ast.Node | null): boolean {
  switch (parent?.kind) {
    case 'CallExpression':
      return parent.callee === read

    case 'TaggedTemplateExpression':
      return parent.tag === read

    // These can preserve a reference (as a call receiver or an assignment target).
    case 'AsExpression':
    case 'NonNullExpression':
      return true

    default:
      return false
  }
}

function needsOriginalBindings(node: ast.Node): boolean {
  switch (node.kind) {
    case 'FuncDeclaration':
    case 'FuncExpression':
    case 'ArrowFunction':
    case 'ClassDeclaration':
    case 'StructExpression':
    case 'ComponentDeclaration':
    case 'HookDeclaration':
    case 'StoreDeclaration':
    case 'DeferStatement':
    case 'MountStatement':
    case 'EffectStatement':
    case 'ElementExpression':
    case 'GoExpression':
    case 'IncDecStatement':
    case 'DeleteStatement':
      return true

    case 'ForInStatement':
      return Boolean(node.go)

    case 'UnaryExpression':
      return node.operator === '++' || node.operator === '--'

    default:
      return false
  }
}

/** Every use must be a value read of an own field. Unknown uses keep the literal intact. */
export function scalarLocals(
  list: readonly ast.Statement[],
  plainArray: (node: ast.ArrayLiteral) => boolean,
): ScalarLocal[] {
  const candidates = new Map<string, ScalarLocal>()

  for (const declaration of list) {
    if (
      declaration.kind !== 'VariableDeclaration' ||
      declaration.keyword !== 'const' ||
      declaration.exported ||
      declaration.isPublic ||
      declaration.pattern ||
      declaration.names.length !== 1 ||
      declaration.values.length !== 1
    ) {
      continue
    }

    const [name] = declaration.names
    const [value] = declaration.values
    const shape = literalFields(value!, plainArray)

    if (shape && shape.fields.size > 0 && name!.name !== '_' && !containsElement(value!))
      candidates.set(name!.name, { declaration, ...shape, reads: new Map() })
  }

  const initialized = new Set<ast.VariableDeclaration>()
  const visit = (
    node: ast.Node,
    parent: ast.Node | null,
    outer: ast.Node | null,
    blocked: boolean,
  ): void => {
    if (candidates.size === 0) return
    if (node.kind === 'Identifier') {
      if (node.name === 'eval') candidates.clear()

      const local = candidates.get(node.name)

      if (!local || node === local.declaration.names[0]) return

      if (
        !blocked &&
        initialized.has(local.declaration) &&
        (parent?.kind === 'MemberExpression' || parent?.kind === 'IndexExpression') &&
        parent.object === node &&
        !usesReference(parent, outer)
      ) {
        const key = keyOf(parent)

        if (
          key !== null &&
          (local.fields.has(key) || (key === 'length' && local.length !== undefined))
        ) {
          local.reads.set(parent, key)

          return
        }
      }

      candidates.delete(node.name)

      return
    }

    const capturesOrMutates = blocked || needsOriginalBindings(node)

    forEachChild(node, (child) =>
      visit(
        child,
        node,
        parent,
        capturesOrMutates ||
          (node.kind === 'AssignmentStatement' && node.targets.includes(child as ast.Expression)),
      ),
    )
  }

  for (const statement of list) {
    if (candidates.size === 0) break
    visit(statement, null, null, false)
    if (statement.kind === 'VariableDeclaration') initialized.add(statement)
  }

  return [...candidates.values()].filter((local) => local.reads.size > 0)
}
