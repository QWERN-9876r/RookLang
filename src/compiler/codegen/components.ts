import type * as ast from '../ast.ts'
import { defaultDom } from '../markup/default-dom.ts'
import { schemaOf } from '../markup/schema.ts'
import { isDecoratorArgument } from '../analysis/decorators.ts'
import { attrsParam } from '../markup/attrs.ts'
import { ownRoot } from '../markup/refs.ts'
import type { Reactive } from './reactive.ts'
import { type Live, type Source } from './reactive.ts'
import { ARROW, lowerFirst, upperFirst } from './syntax.ts'
import { resolveMarkers } from './updates.ts'
import { type Ending, hasEarlyReturn, hasMount, LISTEN } from './component-helpers.ts'
import { StyleEmitter } from './styles.ts'

/**
 * Components, inlined where they are used: `<Card title="Hi" />` becomes a block with the code of
 * `Card`. A component with state also gets the functions that update its markup.
 *
 * A recursive component cannot be inlined into itself, so it becomes a function `$$Tree(...)`. It
 * takes the properties as arguments and returns the node and a function that sets the properties
 * again, which the parent calls when their values depend on its state.
 */

export abstract class ComponentEmitter extends StyleEmitter {
  /** An early `return` in a component: its markup, then the exit from the body. */
  protected override writeStatement(node: ast.Statement): void {
    const early = this.earlyReturns

    if (early && node.kind === 'ReturnStatement' && this.fn === early.fn) {
      const [value] = node.values

      if (value) this.withHoisting(true, () => this.returnedMarkup(value, early))
      this.line(early.exit)
      this.returnedEarly = true

      return
    }

    if (node.kind === 'VariableDeclaration' && node.keyword === 'derived') {
      this.derivedValue(node)

      return
    }

    if (node.kind === 'VariableDeclaration' && node.keyword === 'ref') {
      this.refDeclaration(node)

      return
    }

    // The CSS goes to the start of the module, its values to the element the component creates.
    if (node.kind === 'StyleStatement') return

    const argument = isDecoratorArgument(node)
    const observed = argument && this.reactive?.observer
    const value = argument ? node.values[0] : undefined

    if (observed && value && this.reactive?.dependencies(value).has(observed)) {
      this.withRendering(this.rendering + 1, () => super.writeStatement(node))
    } else super.writeStatement(node)
    if (argument) this.decoratorArgument(node)
  }

  /**
   * `derived double = count * 2` is a variable computed again, first, in the updates of what it
   * reads; one that reads no state is a constant.
   */
  private derivedValue(node: ast.VariableDeclaration): void {
    const { reactive } = this
    const [name] = node.names
    const [value] = node.values

    if (node.body && name) {
      this.derivedBlock(name, node.body.body)

      return
    }

    const sources = reactive && value ? reactive.dependencies(value) : new Set<Source>()

    const declaration = sources.size > 0 ? node : { ...node, keyword: 'const' as const }
    const observed = reactive?.observer && sources.has(reactive.observer)

    if (observed) this.withRendering(this.rendering + 1, () => super.writeStatement(declaration))
    else super.writeStatement(declaration)
    if (!reactive || !name || !value || sources.size === 0) return

    const expression = observed
      ? this.liveExpression(value)
      : this.withHoisting(false, () => this.expression(value, ARROW))

    reactive.compute(sources, `${this.name(name.name)} = ${expression};`)
  }

  /**
   * `derived summary { ... }`: the block becomes a function that computes the value, called first
   * and in the updates of what it reads; one that reads no state runs once. The block computes
   * while the markup is created or updated, so it calls no updates, as the expressions there.
   */
  private derivedBlock(name: ast.Identifier, block: ast.BlockStatement): void {
    const { reactive } = this
    const sources = reactive ? reactive.dependencies(block) : new Set<Source>()
    const [, body] = this.withRendering(this.rendering + 1, () => this.func([], block))
    const variable = this.name(name.name)

    if (!reactive || sources.size === 0) {
      this.line(`const ${variable} = (() => ${body})();`)

      return
    }

    const compute = `$$compute${upperFirst(name.name)}${this.nextId()}`

    this.line(`const ${compute} = () => ${body};`)
    this.line(`let ${variable} = ${compute}();`)
    reactive.compute(sources, `${variable} = ${compute}();`)
  }

  /**
   * An argument of a decorator that reads properties of the component: when they change, it is
   * computed again, and what reads it is updated.
   */
  private decoratorArgument(node: ast.VariableDeclaration): void {
    const { reactive } = this
    const [value] = node.values
    const source = reactive?.sources.get(node.names[0]!.name)

    if (!reactive || !value || !source) return

    // Properties, or an argument of a decorator that includes this one, which changes with them.
    const props = new Set([...reactive.dependencies(value)].filter((each) => each !== source))

    if (props.size === 0) return

    const text =
      reactive.observer && props.has(reactive.observer)
        ? this.liveExpression(value)
        : this.expression(value, ARROW)
    const assignment = `${this.name(source.name)} = ${text};`

    reactive.depend(props, `${assignment}\n${this.indent()}${this.write(source)};`)
  }

  /**
   * Inlines a component: its code goes into a block where its properties are constants. Attribute
   * values are computed before the block, so that the component's own names cannot hide the
   * names they refer to. In live markup, a property whose value depends on the parent's state is
   * a variable, and the parent's updates call a function that sets it.
   */
  protected override expand(
    node: ast.ElementExpression,
    component: ast.ComponentDeclaration,
    live: Live | null,
  ): string {
    const name = component.name.name
    const isFunction = this.functionComponents.has(component)
    const start = this.lines.length

    if (!isFunction) this.line(`// <${name}>`)

    const values = new Map<string, string>()
    const reactiveProps = new Map<string, [string, Set<Source>]>()
    const binders = new Map<string, string>()
    const rest = attrsParam(component)
    const forwarded: ast.JsxAttribute[] = []

    for (const attribute of node.attributes) {
      if (attribute.kind === 'JsxSpreadAttribute') {
        this.spreadProps(attribute.argument, component, live, values, reactiveProps)
        continue
      }

      const bound = attribute.name.name.startsWith('bind:')
      const prop = bound ? attribute.name.name.slice('bind:'.length) : attribute.name.name

      if (prop === 'ref') continue
      if (bound) binders.set(prop, this.binder(attribute.value as ast.Expression))
      if (rest && !component.params.some((param) => param.name.name === prop)) {
        forwarded.push(attribute)
        continue
      }

      const { value } = attribute
      const sources =
        live && value && value.kind !== 'EventHandler' ? live.dependencies(value) : null
      const observer = this.reactive?.observer
      const observed = observer && sources?.has(observer)

      values.set(
        prop,
        observed
          ? this.withRendering(this.rendering + 1, () => this.prop(attribute, component))
          : this.prop(attribute, component),
      )
      reactiveProps.delete(prop)
      if (sources?.size && value?.kind !== 'EventHandler' && value)
        reactiveProps.set(prop, [this.liveExpression(value), sources])
    }

    if (component.params.some((param) => param.name.name === 'children')) {
      const fragment = `$$children${this.nextId()}`

      if (schemaOf(component)?.children) {
        this.line(`const ${fragment} = [];`)
        this.customChildren(fragment, node.children, live)
      } else {
        this.line(`const ${fragment} = document.createDocumentFragment();`)
        this.children(fragment, node.children, live)
      }

      values.set('children', fragment)
    }

    if (rest) values.set(rest.name.name, this.attrsApplier(component, forwarded, live))

    const root = this.rootFor(node)

    if (isFunction) {
      return this.callComponent(component, values, reactiveProps, live, root?.name, binders)
    }

    const result = `$$${lowerFirst(name)}${this.nextId()}`
    const label = hasEarlyReturn(component) ? `$$body${this.nextId()}` : null
    const mountNode = hasMount(component) ? `$$mountNode${this.nextId()}` : null

    this.line(mountNode ? `let ${result}, ${mountNode};` : `let ${result};`)

    const setters = new Map<string, string>()

    for (const [prop, [text, sources]] of reactiveProps) {
      const setter = `$$set${upperFirst(prop)}${this.nextId()}`

      this.line(`let ${setter};`)
      live?.depend(sources, `${setter}(${text});`)
      setters.set(prop, setter)
    }

    const reactive = this.reactiveOf(component, setters.keys())
    const props = component.params.map((param): [string, 'const'] => [param.name.name, 'const'])
    const preset = this.inlineRoot(component, root)
    const block = this.withRefs(component, preset, () =>
      this.withStyles(component, result, () =>
        this.inComponent(reactive, mountNode, () =>
          this.block(() =>
            this.withScope(props, () => {
              for (const param of component.params) {
                const value =
                  values.get(param.name.name) ??
                  (param.defaultValue ? this.expression(param.defaultValue, ARROW) : 'null')
                const name = this.name(param.name.name)
                const binder = binders.get(param.name.name)
                const keyword = setters.has(param.name.name) || param.bind ? 'let' : 'const'

                this.line(`${keyword} ${name} = ${value};`)
                if (binder) reactive.sources.get(param.name.name)!.bound = `${binder}(${name});`
              }

              this.body(component, result, reactive, { kind: 'inline', setters }, label)
            }),
          ),
        ),
      ),
    )
    // The setters may change arguments of decorators, so their markers are resolved too.
    const code = resolveMarkers(this.placeSetters(block, result), reactive, this.options.trace)

    this.line(label ? `${label}: ${code}` : code)

    const copy = this.lines.slice(start).join('\n').split('\n').length
    // By the tag: a component of another module has one of its own here.
    const tag = node.tag?.name ?? name
    const inlined = this.inlined.get(tag) ?? { copies: 0, lines: 0 }

    this.inlined.set(tag, { copies: inlined.copies + 1, lines: inlined.lines + copy })

    return result
  }

  /**
   * A recursive component: `function $$Tree(item) { ...; return [node, setItem]; }`. Every property
   * except `children` may get the caller's state, so all of them are sources here.
   */
  protected override componentFunction(component: ast.ComponentDeclaration): void {
    // `children` and `...attrs` are given once: the setter does not take them.
    const props = component.params.filter((param) => param.name.name !== 'children' && !param.rest)

    this.withFunction('none', component.params, () => {
      const reactive = this.reactiveOf(
        component,
        props.map((param) => param.name.name),
      )
      const result = `$$${lowerFirst(component.name.name)}${this.nextId()}`
      const mountNode = hasMount(component) ? `$$mountNode${this.nextId()}` : null
      // A ref to the component created the element at its top: `$$root`, undefined without one.
      const own = this.takesRoot(component) ? ownRoot(component) : null
      const preset =
        own && typeof own !== 'string' ? { node: own, name: '$$root', created: false } : null
      const params = this.parameters(component.params, '', !!schemaOf(component)?.children)
      // The functions that write bound properties into the caller and the element of a ref come
      // as `this`, not after the properties: a value of a type with more properties passes those
      // after its own, which the function does not take, `comp()` as `comp(id string)`.
      const given = [...this.bindersOf(component, reactive), ...(preset ? ['$$root'] : [])]
      const body = this.withRefs(component, preset, () =>
        this.withStyles(component, result, () =>
          this.inComponent(reactive, mountNode, () =>
            this.block(() => {
              if (given.length > 0) this.line(`const { ${given.join(', ')} } = this ?? {};`)
              this.line(mountNode ? `let ${result}, ${mountNode};` : `let ${result};`)
              this.body(component, result, reactive, { kind: 'function', props }, null)
            }),
          ),
        ),
      )

      // Other modules import an exported component under the name of its function.
      const exported = component.exported ? 'export ' : ''

      this.line(
        `${exported}function $$${component.name.name}(${params}) ${resolveMarkers(body, reactive, this.options.trace)}`,
      )
    })
  }

  /** The statements of the body, then its markup. `label` is for early returns of a block. */
  protected body(
    component: ast.ComponentDeclaration,
    result: string,
    reactive: Reactive,
    ending: Ending,
    label: string | null,
  ): void {
    const saved = this.schema

    this.schema = schemaOf(component) ?? defaultDom()
    try {
      this.withBrowserContext(component, ending, reactive, () =>
        this.componentBody(component, result, reactive, ending, label),
      )
    } finally {
      this.schema = saved
    }
  }

  private componentBody(
    component: ast.ComponentDeclaration,
    result: string,
    reactive: Reactive,
    ending: Ending,
    label: string | null,
  ): void {
    if (reactive.observer) {
      const { name, update, id } = reactive.observer

      this.line(`${LISTEN}${id}${LISTEN}const ${name} = $$observeStore(${update});`)
    }

    const body = component.body.body
    const last = body.at(-1)
    const setup = last?.kind === 'ReturnStatement' ? body.slice(0, -1) : body
    const early = hasEarlyReturn(component)
      ? this.prepareEarlyReturns(result, reactive, ending, label, component)
      : null
    const saved = this.earlyReturns

    this.earlyReturns = early
    try {
      this.blockStatements(setup, () => {
        if (last?.kind !== 'ReturnStatement' || !last.values[0]) return

        const previous = setup.at(-1)

        if (previous && this.blankLineBetween(previous, last)) this.blankLine()

        const value = last.values[0]

        this.commentAnchor(last, () =>
          this.withHoisting(true, () => {
            if (early) this.lastReturn(value, ending, early)
            else this.markup(value, result, reactive, ending)
          }),
        )
      })
    } finally {
      this.earlyReturns = saved
    }
  }
}
