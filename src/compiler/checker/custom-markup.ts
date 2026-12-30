import type * as ast from '../ast.ts'
import type { Completion, ComponentInfo } from './context.ts'
import {
  schemaOf,
  acceptsNode,
  nodeType,
  type Constructor,
  type ElementSchema,
  type Operation,
  type MarkupSchema,
} from '../markup/schema.ts'
import { lookupIn } from './helpers.ts'
import { OperatorChecker } from './operators.ts'
import {
  ANY,
  BOOL,
  STRING,
  UNKNOWN,
  func,
  publicMembers,
  typeToString,
  type Type,
} from './types.ts'

function writable(type: Type, path: string): Type | undefined {
  const parts = path.split('.')

  for (const [index, name] of parts.entries()) {
    const member = publicMembers(type)?.get(name)

    if (!member || member.method || (index === parts.length - 1 && member.readonly)) return
    type = member.type
  }

  return type
}

export abstract class CustomMarkupChecker extends OperatorChecker {
  protected abstract checkEventAttribute(attribute: ast.JsxAttribute, event: Type): void
  protected childType: Type | null = null
  protected customComponentUse(node: ast.ElementExpression): boolean {
    const name = node.tag?.name

    return !!name && !!schemaOf(this.lookupValue(name)?.component?.node)
  }

  protected customMarkup() {
    const schema = schemaOf(this.component?.node)

    return schema?.elements.size ? schema : undefined
  }

  protected nodeType(ref: Constructor): Type {
    return nodeType(ref, (name) => lookupIn(this.moduleScope, name)?.type ?? undefined)
  }

  protected customAttributes(element: ElementSchema) {
    const type = this.nodeType(element.node)
    const attributes = new Map<string, Type>()
    const events = new Map<string, Type>()

    for (const [name, member] of publicMembers(type) ?? []) {
      if (member.method || member.readonly || name === 'children') continue
      if (member.type.kind === 'function') {
        if (/^on[A-Z]/.test(name) && member.type.params[0]) events.set(name, member.type.params[0])
      } else attributes.set(name, member.type)
    }

    for (const [name, path] of element.properties) {
      const property = writable(type, path)

      if (property) attributes.set(name, property)
    }

    for (const [name, event] of element.events) events.set(name, this.nodeType(event))

    return { type, attributes, events }
  }

  protected allowsComponent(info: ComponentInfo): boolean {
    const schema = this.customMarkup()
    const target = schema?.result
    const type =
      info.result ??
      (schemaOf(info.node)?.result ? this.nodeType(schemaOf(info.node)!.result!) : undefined)

    if (!type) return !!schema === !!schemaOf(info.node)?.elements.size
    if (target) return acceptsNode(type, this.nodeType(target))
    if (schema)
      return [...schema.elements.values()].some((element) =>
        acceptsNode(type, this.nodeType(element.node)),
      )

    return acceptsNode(type, this.dom.node)
  }

  protected customAttributeNames(element: ElementSchema, given: Set<string>): Completion[] {
    const { attributes, events } = this.customAttributes(element)

    return [...attributes, ...events]
      .filter(([name]) => !given.has(name))
      .map(([name, type]) => ({ name, kind: 'attribute', detail: typeToString(type) }))
  }

  protected validateSchema(component: ast.ComponentDeclaration): void {
    const schema = schemaOf(component)

    if (!schema) return
    if (this.options.server) this.error('use custom markup in a browser component', component.name)
    if (schema.children && !component.params.some((param) => param.name.name === 'children'))
      this.error('declare children Content to receive custom children', component.name)
    if (schema.elements.size && (schema.text || schema.updateText))
      this.error('use element.content for text in a custom element schema', component.name)
    if (!schema.elements.size) this.validateDomOperations(schema)
    for (const [tag, element] of schema.elements) {
      const type = this.nodeType(element.node)

      for (const [name, path] of element.properties) {
        if (!writable(type, path))
          this.error(
            'attribute "' + name + '" of <' + tag + '> needs a writable property at "' + path + '"',
            component.name,
          )
      }
    }
  }

  private validateDomOperations(schema: MarkupSchema): void {
    const { element, node } = this.dom
    const text = this.options.library?.type('Text') ?? ANY
    const child = this.options.library?.type('ChildNode') ?? element

    if (schema.create) this.checkOperation(schema, schema.create, [STRING], element)
    if (schema.text) this.checkOperation(schema, schema.text, [ANY], text)
    if (schema.updateText) this.checkOperation(schema, schema.updateText, [text, ANY])
    if (schema.append) this.checkOperation(schema, schema.append, [element, node])
    if (schema.remove) this.checkOperation(schema, schema.remove, [element, child])
    if (schema.event) this.checkOperation(schema, schema.event, [element, STRING, func([ANY], [])])
    if (schema.destroy) this.checkOperation(schema, schema.destroy, [element])
  }

  private checkOperation(
    schema: MarkupSchema,
    code: Operation,
    operands: Type[],
    result?: Type,
  ): void {
    this.withScope(() => {
      for (const [i, type] of operands.entries()) {
        const name = '$$operand' + i

        this.scope.values.set(name, { name, type, kind: 'param' })
      }

      for (const name of schema.imports?.keys() ?? [])
        this.scope.values.set(name, { name, type: ANY, kind: 'import' })
      if (code.kind === 'BlockStatement') this.checkStatement(code)
      else if (result) this.expectAssignable(this.checkValue(code, result), result, code)
      else this.checkExpression(code, null)
    })
  }

  protected checkCustomElement(node: ast.ElementExpression): Type {
    const name = node.tag?.name
    const element = name && this.customMarkup()?.elements.get(name)

    if (!element) {
      this.error(
        name
          ? 'unknown custom element <' + name + '>: register it with markup.element'
          : 'use a registered root element instead of a fragment',
        node.tag ?? node,
      )

      return UNKNOWN
    }

    const schema = this.customMarkup()!
    const { type, attributes, events } = this.customAttributes(element)
    const ctor = element.node.type
    const signature =
      ctor.kind === 'classValue'
        ? ctor.info.ctor
        : ctor.kind === 'object'
          ? ctor.construct
          : undefined

    if (schema.create) this.checkOperation(schema, schema.create, [STRING], type)
    else if (signature?.required || (ctor.kind === 'classValue' && ctor.info.abstract))
      this.error(
        'provide markup.create for a tag that cannot be constructed without arguments',
        node.tag!,
      )
    if (schema.destroy) this.checkOperation(schema, schema.destroy, [type])

    const seen = new Set<string>()

    for (const attr of node.attributes) {
      if (attr.kind === 'JsxSpreadAttribute') {
        this.error('write custom attributes explicitly instead of spreading them', attr)
        continue
      }

      const key = attr.name.name

      if (seen.has(key)) this.error('duplicate attribute "' + key + '"', attr.name)
      seen.add(key)

      const event = events.get(key)

      if (event) {
        this.checkEventAttribute(attr, event)
        if (schema.event)
          this.checkOperation(schema, schema.event, [type, STRING, func([event], [])])
        continue
      }

      const expected = attributes.get(key)

      if (!expected) {
        this.error('<' + name + '> has no attribute "' + key + '"', attr.name)
        continue
      }

      const value = attr.value

      if (value?.kind === 'EventHandler') {
        this.error('use an expression for "' + key + '"', value)
        continue
      }

      const actual = value ? this.checkValue(value, expected) : BOOL

      this.expectAssignable(
        actual,
        expected,
        value ?? attr,
        ' for attribute "' + key + '" of <' + name + '>',
      )
    }

    const childField = publicMembers(type)?.get('children')?.type
    const childType = element.content
      ? null
      : element.children
        ? this.nodeType(element.children)
        : childField?.kind === 'array'
          ? childField.element
          : null

    if (childType) {
      if (node.children.length && !schema.append && childField?.kind !== 'array')
        this.error('provide markup.append or a children array for <' + name + '>', node.tag!)
      if (
        schema.append &&
        !schema.remove &&
        childField?.kind !== 'array' &&
        node.children.some(
          (child) =>
            child.kind === 'JsxStatementContainer' || child.kind === 'JsxExpressionContainer',
        )
      )
        this.error('provide markup.remove for dynamic children of <' + name + '>', node.tag!)
      if (node.children.length && schema.append)
        this.checkOperation(schema, schema.append, [type, childType])
      if (node.children.length && schema.remove)
        this.checkOperation(schema, schema.remove, [type, childType])
      this.checkTypedChildren(node.children, childType)
    } else if (node.children.length) {
      if (!element.content && attributes.get('text')?.kind !== 'string') {
        this.error(
          '<' + name + '> takes no children: declare a child type with element.children',
          node.children[0]!,
        )
      } else {
        let content: Type = STRING

        for (const child of node.children) {
          if (child.kind === 'JsxText') continue

          const value =
            child.kind === 'JsxExpressionContainer' ? this.checkValue(child.expression) : UNKNOWN

          if (node.children.length === 1) content = value
          if (
            child.kind !== 'JsxExpressionContainer' ||
            !['string', 'number', 'bigint', 'literal', 'null'].includes(value.kind)
          )
            this.error('<' + name + '> accepts only text or numbers as content', child)
        }

        if (element.content) this.checkOperation(schema, element.content, [type, content])
      }
    }

    return type
  }

  protected checkTypedChildren(children: readonly ast.JsxChild[], expected: Type): void {
    const previous = this.childType

    this.childType = expected
    try {
      for (const child of children) {
        if (child.kind === 'JsxStatementContainer') this.checkStatement(child.statement)
        else if (child.kind === 'JsxText') this.checkChildType(STRING, child)
        else {
          const value = child.kind === 'ElementExpression' ? child : child.expression

          this.checkChildType(this.checkValue(value), value)
        }
      }
    } finally {
      this.childType = previous
    }
  }

  protected override checkChildType(type: Type, at: ast.Node): void {
    if (
      this.childType &&
      (this.childType !== this.dom.node ||
        (at.kind === 'ElementExpression' && this.customComponentUse(at))) &&
      !acceptsNode(type, this.childType)
    )
      this.error(
        'expected child ' + typeToString(this.childType) + ', got ' + typeToString(type),
        at,
      )
  }
}
