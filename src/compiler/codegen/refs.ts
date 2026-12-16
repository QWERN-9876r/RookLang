import type * as ast from '../ast.ts'
import { attrsParam } from '../markup/attrs.ts'
import { originOf } from '../analysis/decorator-copy.ts'
import { mentionsName } from '../analysis/names.ts'
import {
  componentRoot,
  constantAttributes,
  isComponentUse,
  ownRoot,
  ownRoots,
  refBindings,
  refName,
  refTargets,
  type Root,
} from '../markup/refs.ts'
import { hasClass } from '../css/styles.ts'
import { isSvgElement, svgElements } from '../markup/svg.ts'
import { forEachChild } from '../ast/walk.ts'
import type { Creation } from './creation.ts'
import { EarlyReturnEmitter } from './early-returns.ts'

/**
 * Refs: `ref input` creates the element of `<input ref={input} />` where it is declared, with its
 * constant attributes, and the markup fills that element in instead of creating one.
 *
 * `<Card ref={card} />` creates the element at the top of what `Card` returns. An inlined `Card`
 * fills it in under a name of its own, `$$root4`, since its own names may hide `card`; the
 * function of `Card` gets it as its last argument, `$$root`, which is undefined without a ref.
 */

/** The element at the top of the markup of the component being written, created by a ref. */
export interface RootPreset {
  /** The element, or the use of a component, at the top of the component's own markup. */
  node: ast.ElementExpression
  /** The variable with the element. */
  name: string
  /** False for `$$root` of a function: the element is created when the caller gave none. */
  created: boolean
  constants?: false
}

export abstract class RefEmitter extends EarlyReturnEmitter {
  /** The elements that the refs of the component being written are bound to. */
  private refElements = new Map<string, ast.ElementExpression>()
  /** Those of them that are SVG elements. */
  private svgTargets = new Set<ast.ElementExpression>()
  private rootPreset: RootPreset | null = null
  private rootElements = new Set<ast.ElementExpression>()
  private refModes = new Map<string, 'list' | 'optional' | 'several'>()
  /** Tags of components that refs point to or that are at the top of components: lazily. */
  private rootTags: Set<string> | null = null

  /** Writes the code of a component: its refs, and the element at its top if a ref created it. */
  protected withRefs<T>(
    component: ast.ComponentDeclaration,
    preset: RootPreset | null,
    emit: () => T,
  ): T {
    const saved = {
      refElements: this.refElements,
      svgTargets: this.svgTargets,
      rootPreset: this.rootPreset,
      rootElements: this.rootElements,
      refModes: this.refModes,
      inSvg: this.inSvg,
      attrsParam: this.attrsParam,
    }

    this.refElements = refTargets(component.body)
    this.svgTargets = this.refElements.size > 0 ? svgElements(component.body) : new Set()
    this.rootPreset = preset
    this.refModes = new Map()

    const roots = preset && ownRoots(component)

    this.rootElements = new Set(Array.isArray(roots) ? roots : [])
    for (const binding of refBindings(component.body)) {
      const ref = refName(binding.element)

      if (ref === null) continue
      if (binding.repeated === 'for') this.refModes.set(ref, 'list')
      else if (binding.repeated === 'if' || binding.repeated === 'switch')
        this.refModes.set(ref, 'optional')
      else {
        const first = this.refElements.get(ref)

        if (first && originOf(first) !== originOf(binding.element))
          this.refModes.set(ref, 'several')
      }
    }

    // The markup of a component starts outside <svg>, wherever the component is used.
    this.inSvg = false
    // Its `{...attrs}` applies the attributes it was given.
    this.attrsParam = attrsParam(component)?.name.name ?? null
    try {
      return emit()
    } finally {
      this.refElements = saved.refElements
      this.svgTargets = saved.svgTargets
      this.rootPreset = saved.rootPreset
      this.rootElements = saved.rootElements
      this.refModes = saved.refModes
      this.inSvg = saved.inSvg
      this.attrsParam = saved.attrsParam
    }
  }

  /** `ref input`: `const input = document.createElement("input");` and its constant attributes. */
  protected refDeclaration(node: ast.VariableDeclaration): void {
    for (const id of node.names) {
      const name = this.name(id.name)
      const target = this.refElements.get(id.name)
      const preset = target && this.rootElements.has(target) ? this.rootPreset : null
      const mode = this.refModes.get(id.name)

      if (mode === 'optional' || mode === 'list') {
        this.line(mode === 'list' ? `const ${name} = [];` : `let ${name} = null;`)
        continue
      }

      if (preset?.created) {
        this.line(`const ${name} = ${preset.name};`)
        continue
      }

      const element = target ? this.elementOf(target) : null

      // Only without the checker: it reports a ref that points to no element.
      if (!element?.tag) {
        this.line(`const ${name} = null;`)
        continue
      }

      const tag = element.tag.name
      // The root of another component has no <svg> above it in its own markup.
      const svg = element === target ? this.svgTargets.has(target) : isSvgElement(tag, false)
      const referred = target && isComponentUse(target) && this.components.get(target.tag!.name)
      const roots = referred && ownRoots(referred)

      if (mode === 'several' || (Array.isArray(roots) && roots.length > 1)) {
        const created = this.createElement(tag, svg)

        this.line(`const ${name} = ${preset ? `${preset.name} ?? ` : ''}${created};`)
        continue
      }

      const scope = this.scopeOf(element)
      const constants = constantAttributes(element)
      // The class of the style is constant too, when the element has no class of its own.
      const scopeClass = scope && !hasClass(element) ? scope : null
      let creation: Creation = { covered: new Set(), scoped: false }

      if (preset) {
        this.line(`const ${name} = ${preset.name} ?? ${this.createElement(tag, svg)};`)
      } else {
        creation = this.createWith(
          `const ${name}`,
          name,
          tag,
          svg,
          constants,
          null,
          scope,
          scopeClass,
        )
      }

      for (const attribute of constants) {
        if (!creation.covered.has(attribute)) this.attribute(name, tag, attribute, null, svg, scope)
      }

      if (scopeClass !== null && !creation.scoped) this.scopeClass(name, scopeClass, svg)
    }
  }

  /**
   * The element that markup fills in instead of creating one: that of its ref, which has its
   * constant attributes already, or the one a ref to the component created.
   */
  protected override presetElement(
    node: ast.ElementExpression,
  ): { name: string; created: boolean; constants?: false } | null {
    const ref = refName(node)

    if (ref !== null && !this.isDynamicRef(ref)) {
      const preset = { name: this.name(ref), created: true }

      return this.refModes.get(ref) === 'several' ? { ...preset, constants: false } : preset
    }

    return this.rootElements.has(node) && node.tag !== null ? this.rootPreset : null
  }

  /** What a use of a component gives it as the element at its top. */
  protected rootFor(use: ast.ElementExpression): { name: string; created: boolean } | null {
    return this.presetElement(use)
  }

  protected override bindDynamicRef(node: ast.ElementExpression, value: string): void {
    const ref = refName(node)

    if (ref === null) return

    const name = this.name(ref)

    switch (this.refModes.get(ref)) {
      case 'optional':
        this.line(`$$bindRef(${value}, ($$ref) => { ${name} = $$ref; });`)
        break

      case 'list':
        this.line(`$$collectRef(${value}, ${name});`)
        break

      default:
        break
    }
  }

  protected override orderRefs(node: ast.Node): string {
    const names = new Set<string>()
    const find = (child: ast.Node): void => {
      const ref = child.kind === 'ElementExpression' && refName(child)

      if (ref && this.refModes.get(ref) === 'list') names.add(this.name(ref))
      forEachChild(child, find)
    }

    if (this.refModes.size > 0) find(node)

    return [...names].map((name) => ` $$sortRefs(${name});`).join('')
  }

  private isDynamicRef(ref: string): boolean {
    const mode = this.refModes.get(ref)

    return mode === 'optional' || mode === 'list'
  }

  /** The preset of an inlined component, whose names may hide the variable with the element. */
  protected inlineRoot(
    component: ast.ComponentDeclaration,
    given: { name: string; created: boolean } | null,
  ): RootPreset | null {
    const own = ownRoot(component)

    if (!given || typeof own === 'string') return null

    let { name } = given

    if (!name.startsWith('$$') && mentionsName(component, new Set([name.replace(/\$$/, '')]))) {
      name = `$$root${this.nextId()}`
      this.line(`const ${name} = ${given.name};`)
    }

    const roots = ownRoots(component)

    return {
      node: own,
      name,
      created: given.created,
      ...(Array.isArray(roots) && roots.length > 1 ? { constants: false } : {}),
    }
  }

  /**
   * Whether the function of a component takes `$$root`: when the element at its top is known, and
   * a ref may point to it, here or in another module, or a component that does returns it.
   */
  protected takesRoot(component: ast.ComponentDeclaration): boolean {
    if (typeof this.componentRootOf(component, new Set()) === 'string') return false

    this.rootTags ??= this.findRootTags()

    return component.exported || this.rootTags.has(component.name.name)
  }

  private findRootTags(): Set<string> {
    const tags = new Set<string>()
    const visit = (node: ast.Node): void => {
      if (node.kind === 'ElementExpression' && isComponentUse(node) && refName(node) !== null) {
        tags.add(node.tag!.name)
      }

      forEachChild(node, visit)
    }

    visit(this.program)
    for (const component of this.components.values()) {
      const own = ownRoot(component)

      if (typeof own !== 'string' && isComponentUse(own)) tags.add(own.tag!.name)
    }

    return tags
  }

  /** The element that markup creates: itself, or the one at the top of the component it uses. */
  private elementOf(node: ast.ElementExpression): ast.ElementExpression | null {
    if (!isComponentUse(node)) return node

    const component = this.components.get(node.tag!.name)
    const root = component ? this.componentRootOf(component, new Set()) : null

    return typeof root === 'string' ? null : root
  }

  private componentRootOf(
    component: ast.ComponentDeclaration,
    seen: Set<ast.ComponentDeclaration>,
  ): Root {
    const imported = this.importedRoots.get(component)

    if (imported !== undefined) return imported
    seen.add(component)

    return componentRoot(component, (tag) => {
      const other = this.components.get(tag)

      return other && !seen.has(other) ? this.componentRootOf(other, seen) : undefined
    })
  }
}
