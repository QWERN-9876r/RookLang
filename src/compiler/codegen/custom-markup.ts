import type * as ast from '../ast.ts'
import type { ElementSchema, MarkupSchema } from '../markup/schema.ts'
import { CreationEmitter } from './creation.ts'
import { publicMembers } from '../checker/types.ts'
import { nodeType } from '../markup/schema.ts'
import { eventName } from './element-helpers.ts'
import type { Live } from './reactive.ts'

export abstract class CustomMarkupEmitter extends CreationEmitter {
  protected abstract create(node: ast.ElementExpression, live: Live | null): string
  protected abstract withContentTarget<T>(element: string, emit: () => T): T

  protected customBuild(
    node: ast.ElementExpression,
    declaration: string | null,
    live: Live | null,
    element: ElementSchema,
  ): string {
    const schema = this.schema!
    const tag = node.tag!.name
    const name = declaration?.split(' ').at(-1) ?? this.elementName(tag)
    const creation = schema.create
      ? this.operation(schema.create, JSON.stringify(tag))
      : 'new ' + this.name(element.node.runtime ?? element.node.name) + '()'

    this.line(`${declaration ?? 'const ' + name} = ${creation};`)
    if (schema.destroy) {
      const cleanup = this.operation(schema.destroy, name)

      this.line(`$$onRemove(() => { ${cleanup} });`)
    }

    for (const attr of node.attributes) {
      if (attr.kind !== 'JsxAttribute') continue

      const key = attr.name.name
      const { value } = attr

      if (element.events.has(key) || /^on[A-Z]/.test(key)) {
        const handler = this.handler(value)

        this.line(
          schema.event
            ? this.operation(schema.event, name, JSON.stringify(eventName(key)), handler)
            : `${name}.${key} = ${handler};`,
        )
        continue
      }

      const path = element.properties.get(key) ?? key

      if (value && value.kind !== 'EventHandler')
        this.setLive(live, value, (text) => `${name}.${path} = ${text};`)
      else this.line(`${name}.${path} = true;`)
    }

    if (node.children.length) {
      const fields = publicMembers(nodeType(element.node, () => undefined))

      if (
        element.content ||
        (!element.children && fields?.get('children')?.type.kind !== 'array')
      ) {
        this.customText(name, element, node.children, live)
      } else this.customChildren(name, node.children, live, schema)
    }

    return name
  }

  private customText(
    name: string,
    element: ElementSchema,
    children: ast.JsxChild[],
    live: Live | null,
  ): void {
    const parts = children.map((child) => {
      if (child.kind === 'JsxText') return JSON.stringify(child.value)
      if (child.kind !== 'JsxExpressionContainer') throw new Error('expected text content')

      const value = this.liveExpression(child.expression)

      return children.length === 1 ? value : `String(${value} ?? "")`
    })
    const text = parts.join(' + ')
    const assignment = element.content
      ? this.operation(element.content, name, /^[$\w]+$/.test(text) ? text : '(' + text + ')')
      : `${name}.text = ${children[0]?.kind === 'JsxText' || parts.length > 1 ? text : 'String(' + text + ' ?? "")'};`

    this.line(assignment)
    if (live)
      live.depend(new Set(children.flatMap((child) => [...live.dependencies(child)])), assignment)
  }

  /** A bridge accepts an array of scene nodes. A scene parent uses its own insertion operation. */
  protected customChildren(
    parent: string,
    children: ast.JsxChild[],
    live: Live | null,
    schema?: MarkupSchema,
  ): void {
    const sources = new Set(
      children.flatMap((child) =>
        child.kind === 'ElementExpression' ? [] : [...(live?.dependencies(child) ?? [])],
      ),
    )

    if (live && sources.size) {
      const stable = new Map<ast.JsxChild, string>()
      const first = children.findIndex(
        (child) => child.kind !== 'ElementExpression' && live.dependencies(child).size > 0,
      )

      this.customChildren(parent, children.slice(0, first), live, schema)

      const tail = children.slice(first)

      // Static siblings stay alive even when a preceding block changes its length.
      for (const child of tail) {
        if (child.kind === 'ElementExpression') stable.set(child, this.create(child, live))
      }

      const id = this.nextId()
      const list = '$$nodes' + id
      const dispose = '$$dispose' + id
      const update = '$$render' + id

      this.line(`let ${list} = [], ${dispose};`)

      const body = this.block(() => {
        const render = this.block(() => {
          this.line('const $$items = [];')
          this.collectChildren('$$items', tail, stable)
          this.line('return $$items;')
        })

        this.line(`const [$$next, $$cleanup] = $$owned(() => ${render});`)
        if (schema) this.each(list, (child) => this.detach(schema, parent, child))
        else this.line(`${parent}.length -= ${list}.length;`)
        this.line(`${dispose}?.();`)
        this.line(`${list} = $$next;`)
        this.line(`${dispose} = $$cleanup;`)
        this.each(list, (child) => this.append(schema, parent, child))
      })

      this.line(`const ${update} = () => ${body};`)
      this.line(`${update}();`)

      const cleanup = this.block(() => {
        if (schema?.remove) this.each(list, (child) => this.detach(schema, parent, child))
        this.line(`${dispose}();`)
      })

      this.line(`$$onRemove(() => ${cleanup});`)
      live.depend(sources, `${update}();`)

      return
    }

    for (const child of children) {
      if (child.kind === 'ElementExpression') {
        const name = this.create(child, live)

        this.append(schema, parent, name)
        if (schema?.remove)
          this.line(`$$onRemove(() => { ${this.operation(schema.remove, parent, name)} });`)
      } else if (child.kind === 'JsxStatementContainer') {
        const list = '$$items' + this.nextId()

        this.line(`const ${list} = [];`)
        this.withContentTarget(list, () => this.statement(child.statement))
        this.each(list, (item) => this.append(schema, parent, item))
      } else if (child.kind === 'JsxExpressionContainer') {
        const value = this.liveExpression(child.expression)
        const kind = this.typeOf(child.expression)?.kind

        if (kind === 'array') this.each(value, (item) => this.append(schema, parent, item))
        else if (kind === 'nullable' || kind === 'null') {
          const name = '$$child' + this.nextId()

          this.line(`const ${name} = ${value};`)
          this.line(`if (${name} != null) ${this.block(() => this.append(schema, parent, name))}`)
        } else if (schema?.append && child.expression.kind !== 'Identifier') {
          const name = '$$child' + this.nextId()

          this.line(`const ${name} = ${value};`)
          this.append(schema, parent, name)
        } else this.append(schema, parent, value)
      }
    }
  }

  private collectChildren(
    list: string,
    children: ast.JsxChild[],
    stable: Map<ast.JsxChild, string>,
  ): void {
    for (const child of children) {
      if (child.kind === 'JsxStatementContainer')
        this.withContentTarget(list, () => this.statement(child.statement))
      else if (child.kind === 'ElementExpression') this.line(`${list}.push(${stable.get(child)});`)
      else if (child.kind === 'JsxExpressionContainer') {
        const kind = this.typeOf(child.expression)?.kind
        const value = this.liveExpression(child.expression)

        if (kind === 'nullable' || kind === 'null') {
          const name = '$$child' + this.nextId()

          this.line(`const ${name} = ${value};`)
          this.line(`if (${name} != null) ${list}.push(${name});`)
        } else this.line(`${list}.push(${kind === 'array' ? '...' : ''}${value});`)
      }
    }
  }

  private each(list: string, emit: (child: string) => void): void {
    const item = '$$child' + this.nextId()
    const body = this.block(() => emit(item))

    this.line(`for (const ${item} of ${list}) ${body}`)
  }

  private append(schema: MarkupSchema | undefined, parent: string, child: string): void {
    if (schema?.append) this.line(this.operation(schema.append, parent, child))
    else this.line(`${parent}${schema ? '.children' : ''}.push(${child});`)
  }

  private detach(schema: MarkupSchema, parent: string, child: string): void {
    if (schema.remove) this.line(this.operation(schema.remove, parent, child))
    else this.line(`${parent}.children.splice(${parent}.children.indexOf(${child}), 1);`)
  }
}
