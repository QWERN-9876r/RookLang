import type * as ast from '../ast.ts'
import { attributeProperty } from '../markup/attrs.ts'
import { AttributeEmitter } from './attributes.ts'
import type { Live } from './reactive.ts'
import { ARROW } from './syntax.ts'

/** Attributes set during creation, before bindings, handlers and spreads. */
export interface Creation {
  covered: Set<ast.JsxAttribute | ast.JsxSpreadAttribute>
  /** Whether the class of the style is given too. */
  scoped: boolean
}

/** An initial DOM property or attribute. Literal entries need no temporary value. */
interface Entry {
  attribute: boolean
  key: string
  value: string
  literal: boolean
}

export abstract class CreationEmitter extends AttributeEmitter {
  /**
   * Writes `declaration = <a new element>`. It is given the attributes before the
   * first spread, which may override them, except those that need more than a value: handlers,
   * `bind:`, styles, properties of web components and attributes that may be null. `scopeClass`
   * is the class of the style for an element without a class attribute.
   */
  protected createWith(
    declaration: string,
    element: string,
    tag: string,
    svg: boolean,
    attributes: readonly (ast.JsxAttribute | ast.JsxSpreadAttribute)[],
    live: Live | null,
    scope: string | null,
    scopeClass: string | null,
  ): Creation {
    const covered = new Set<ast.JsxAttribute | ast.JsxSpreadAttribute>()

    const entries: Entry[] = []

    for (const attribute of attributes) {
      if (attribute.kind === 'JsxSpreadAttribute') break

      const entry = this.entry(element, tag, attribute, live, svg, scope)

      if (entry) {
        entries.push(entry)
        covered.add(attribute)
      }
    }

    if (scopeClass !== null) {
      entries.push({
        attribute: svg,
        key: svg ? 'class' : 'className',
        value: JSON.stringify(scopeClass),
        literal: true,
      })
    }

    if (svg) {
      const fields = entries.map(({ key, value }) => {
        if (!/^[A-Za-z_$][\w$]*$/.test(key)) return `${JSON.stringify(key)}: ${value}`

        return key === value ? key : `${key}: ${value}`
      })
      const options = fields.length > 0 ? `, { ${fields.join(', ')} }` : ''

      this.line(`${declaration} = $$svgElement(${JSON.stringify(tag)}${options});`)
    } else {
      this.createHtml(declaration, element, tag, entries)
    }

    return { covered, scoped: scopeClass !== null }
  }

  private createHtml(declaration: string, element: string, tag: string, entries: Entry[]): void {
    const properties = new Map<string, string>()
    const attributes = new Map<string, string>()

    // Keep the order of the initial values: evaluate them before constructing the element, first
    // properties, then attributes. A custom element constructor can change values these read.
    for (const group of [properties, attributes]) {
      for (const entry of entries) {
        if (entry.attribute !== (group === attributes)) continue

        let value = entry.value

        if (!entry.literal) {
          const name = `$$attributeValue${this.nextId()}`

          this.line(`const ${name} = ${value};`)
          value = name
        }

        group.set(entry.key, value)
      }
    }

    this.line(`${declaration} = ${this.createElement(tag, false)};`)
    for (const [key, value] of properties) this.line(`${element}.${key} = ${value};`)
    for (const [key, value] of attributes) {
      this.line(`${element}.setAttribute(${JSON.stringify(key)}, ${value});`)
    }
  }

  /** What `attribute()` would set, as an initial property or attribute, if it is a value. */
  private entry(
    element: string,
    tag: string,
    attribute: ast.JsxAttribute,
    live: Live | null,
    svg: boolean,
    scope: string | null,
  ): Entry | null {
    const name = attribute.name.name
    const { value } = attribute

    if (name === 'ref' || name === 'style' || name.startsWith('bind:') || /^on[A-Z]/.test(name)) {
      return null
    }

    if (value?.kind === 'EventHandler' || (!svg && this.webComponentProperty(tag, name))) {
      return null
    }

    if (name === 'class' && scope) {
      const key = svg ? 'class' : 'className'

      if (value === null || value.kind === 'StringLiteral') {
        const classes = `${value?.value ?? ''} ${scope}`.trim()

        return { attribute: svg, key, value: JSON.stringify(classes), literal: true }
      }

      return this.valueEntry(element, svg, key, value, live, (text) => {
        return `\`\${${this.classText(value, text)}} ${scope}\``
      })
    }

    if (name === 'class' && value !== null && this.isClassList(value)) {
      const key = svg ? 'class' : 'className'

      return this.valueEntry(element, svg, key, value, live, (text) => `$$classes(${text})`)
    }

    // SVG attributes are set with setAttribute: their properties are objects.
    const property = svg
      ? null
      : attributeProperty(tag, name, value, value ? this.typeOf(value) : undefined)

    if (value === null) {
      return property?.type.kind === 'bool'
        ? { attribute: false, key: property.name, value: 'true', literal: true }
        : { attribute: true, key: name, value: '""', literal: true }
    }

    if (property) {
      const wrap = name === 'class' ? (text: string) => this.classText(value, text) : undefined

      return this.valueEntry(element, false, property.name, value, live, wrap)
    }

    // A null value leaves the attribute out, which takes a statement.
    if (this.typeOf(value)?.kind === 'nullable') return null

    return this.valueEntry(element, true, name, value, live)
  }

  /** An entry whose value may depend on state: then it is also set again on updates. */
  private valueEntry(
    element: string,
    attribute: boolean,
    key: string,
    value: ast.Expression,
    live: Live | null,
    wrap: (text: string) => string = (text) => text,
  ): Entry {
    const sources = live && value.kind !== 'StringLiteral' ? live.dependencies(value) : null

    if (!live || !sources || sources.size === 0) {
      const original = this.expression(value, ARROW)
      const text = wrap(original)
      const literal =
        original === text &&
        (value.kind === 'StringLiteral' ||
          value.kind === 'NumberLiteral' ||
          value.kind === 'BooleanLiteral' ||
          value.kind === 'NullLiteral')

      return { attribute, key, value: text, literal }
    }

    const text = wrap(this.liveExpression(value))

    live.depend(
      sources,
      attribute
        ? `${element}.setAttribute(${JSON.stringify(key)}, ${text});`
        : `${element}.${key} = ${text};`,
    )

    return { attribute, key, value: text, literal: false }
  }
}
