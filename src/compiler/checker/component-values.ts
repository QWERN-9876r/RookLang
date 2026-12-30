import type * as ast from '../ast.ts'
import { schemaOf } from '../markup/schema.ts'
import { ServerComponentChecker } from './server-components.ts'
import type { ComponentInfo } from './context.ts'
import { isUntyped } from './helpers.ts'
import { HTML } from './server.ts'

import {
  ANY,
  isNullable,
  typeToString,
  UNKNOWN,
  type ComponentParam,
  type ComponentType,
  type Type,
} from './types.ts'

// Components as values: `content: Intro` has the type `comp()`, and a tag takes the component
// from a value, `<section.content />`, or `<Page />` when `Page` is a variable. Such a tag passes
// the properties by their positions in the type, so the component is a function in its module.

export abstract class ComponentValueChecker extends ServerComponentChecker {
  private readonly untypedImports = new Set<ast.StringLiteral>()

  /** `Card` as a value: `comp(title string, kind ?Kind)`, without `...attrs`. */
  protected override componentValue(info: ComponentInfo): ComponentType {
    const params: ComponentParam[] = info.node.params.flatMap((param) => {
      const prop = info.props.get(param.name.name)

      return param.rest || !prop ? [] : [{ name: param.name.name, ...prop }]
    })

    // On the server the value is a function that gives what the component does.
    if (!this.server && !schemaOf(info.node)) return { kind: 'component', params }

    return { kind: 'component', params, result: this.componentResult(info, new Set()) }
  }

  /** `<section.content title="Hi" />`: the attributes are checked against the type of the value. */
  protected override checkValueTagUse(
    node: ast.ElementExpression,
    tag: ast.Identifier,
    value: ast.Expression,
  ): Type {
    const type = this.checkValue(value)
    const name = tag.name

    const binding = value === tag ? this.lookupValue(name) : undefined

    if (binding?.failedImport) return this.server ? ANY : this.dom.node
    if (binding?.importSource && type.kind === 'any') {
      const source = binding.importSource

      if (!this.untypedImports.has(source)) {
        this.untypedImports.add(source)
        this.error(
          `missing component information for "${source.value}": import the public .rk source or provide a component type`,
          source,
        )
      }

      return this.server ? ANY : this.dom.node
    }

    if (isUntyped(type) || type.kind !== 'component') {
      if (isNullable(type)) {
        // A path of fields is narrowed like a variable: `{if page.other != null { <page.other /> }}`.
        this.error(
          `<${name}> may be null: show it with {if}, e.g. {if ${name} != null { <${name} /> }}`,
          tag,
        )
      } else if (!isUntyped(type)) {
        this.error(
          `<${name}> is ${typeToString(type)}, not a component: give it a type like comp(title string)`,
          tag,
        )
      } else if (
        type.kind === 'any' &&
        !this.server &&
        (node.attributes.length > 0 || node.children.length > 0)
      ) {
        // The tag passes the properties by position, which only the type knows.
        this.error(
          `<${name}> is any, so the order of its properties is not known: give it a type like comp(title string)`,
          tag,
        )
      }

      this.checkValueTagAttributes(node, null)

      return this.server ? ANY : this.dom.node
    }

    this.checkValueTagAttributes(node, type)

    // On the server the properties go as an object, and the tag gives what the component does.
    return type.result ?? (this.server ? HTML : this.dom.node)
  }

  private checkValueTagAttributes(node: ast.ElementExpression, type: ComponentType | null): void {
    const name = node.tag!.name
    const given = new Set<string>()

    for (const attribute of node.attributes) {
      if (attribute.kind === 'JsxSpreadAttribute') {
        this.checkValue(attribute.argument)
        // After the error, missing properties would only repeat it.
        for (const param of type?.params ?? []) given.add(param.name)
        this.error(
          `<${name}> takes its component from a value, so its properties are passed one by one, not spread`,
          attribute,
        )
        continue
      }

      const attributeName = attribute.name.name
      const param = type?.params.find((each) => each.name === attributeName)

      if (attributeName === 'ref') {
        this.error(
          `ref cannot point to <${name}>: its component is a value, so its element is not known in advance`,
          attribute,
        )
        continue
      }

      // The type of the value does not say which properties are bound.
      if (attributeName.startsWith('bind:')) {
        const { value } = attribute

        if (value && value.kind !== 'EventHandler') this.checkValue(value)
        this.error(
          `<${name}> takes its component from a value, so it cannot bind its properties; pass a function, e.g. onChange={...}`,
          attribute.name,
        )
        continue
      }

      if (given.has(attributeName)) {
        this.error(`duplicate property "${attributeName}"`, attribute.name)
      }

      given.add(attributeName)
      if (attributeName === 'children' && param) {
        this.error(`pass children between the tags: <${name}>...</${name}>`, attribute.name)
      } else if (param) {
        this.checkProp(attribute, param.type, name)
      } else if (type) {
        this.error(`<${name}> has no property "${attributeName}"`, attribute.name)
      } else {
        this.checkProp(attribute, UNKNOWN, name)
      }
    }

    for (const param of type?.params ?? []) {
      if (!param.optional && !given.has(param.name)) {
        this.error(`<${name}> needs the property "${param.name}"`, node.tag!)
      }
    }

    if (type && node.children.length > 0 && !type.params.some((each) => each.name === 'children')) {
      this.error(`<${name}> takes no children`, node.children[0]!)
    }

    const children = type?.params.find((param) => param.name === 'children')?.type

    if (children?.kind === 'array' && !this.server)
      this.checkTypedChildren(node.children, children.element)
    else this.checkChildren(node.children)
  }
}
