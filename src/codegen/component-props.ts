import type * as ast from '../ast.ts';
import { attrsTarget } from '../attrs.ts';
import { usesBrowserContext } from '../browser-context.ts';
import { spreadFields } from '../checker/types.ts';
import { declaredNames } from '../names.ts';
import { isSvgElement } from '../svg.ts';
import { isConstant, isSimple, rootName } from './analysis.ts';
import { ControlFlowEmitter } from './control-flow.ts';
import { Reactive, type Live, type Source, updatesOf } from './reactive.ts';
import { rootsOf } from './shared.ts';
import { storeRead } from './store-reads.ts';
import { ARROW, indentMore, lowerFirst, POSTFIX, upperFirst } from './syntax.ts';
import { type EarlyReturns, withoutTrailingUndefined } from './component-helpers.ts';

/** The properties of components: their values, spread objects, and calls of function components. */
export abstract class ComponentPropsEmitter extends ControlFlowEmitter {
  /**
   * The attributes of a use that are not properties of the component, as a function that sets them
   * on the element `{...attrs}` is on: `($$target) => { $$target.disabled = true; }`. It is
   * written here, so their values see the names of the caller; when they depend on its state, the
   * element is kept for its updates. A class or a style is added to that of the element.
   */
  protected attrsApplier(
    component: ast.ComponentDeclaration,
    attributes: readonly ast.JsxAttribute[],
    live: Live | null,
  ): string {
    const tag = attrsTarget(component)?.tag?.name;

    if (!tag || attributes.length === 0) return 'null';

    const svg = isSvgElement(tag, false);
    const id = this.nextId();
    const reactive = attributes.some(
      ({ value }) =>
        live !== null &&
        value !== null &&
        value.kind !== 'EventHandler' &&
        live.dependencies(value).size > 0,
    );
    const element = reactive ? `$$attrsElement${id}` : '$$target';

    if (reactive) this.line(`let ${element};`);

    const body = this.block(() => {
      if (reactive) this.line(`${element} = $$target;`);
      for (const attribute of attributes) {
        const { name, value } = attribute;

        if (name.name === 'class' && value?.kind === 'StringLiteral') {
          const classes = value.value.split(/\s+/).filter(Boolean);

          this.line(
            `${element}.classList.add(${classes.map((each) => JSON.stringify(each)).join(', ')});`,
          );
        } else if (name.name === 'style' && value?.kind === 'StringLiteral') {
          this.line(`${element}.style.cssText += ${JSON.stringify(`; ${value.value}`)};`);
        } else {
          this.attribute(element, tag, attribute, live, svg);
        }
      }
    });
    const applier = `$$attrs${id}`;

    this.line(`const ${applier} = ($$target) => ${body};`);

    return applier;
  }

  protected readonly componentNames = new Map<ast.ComponentDeclaration, Set<string>>();

  protected browserContext: string | null = null;

  protected earlyReturns: EarlyReturns | null = null;

  protected readonly pendingSetters = new Map<string, string[]>();

  /**
   * In a component with `mount`: the variable that gets its first node once the markup is
   * created, so that `$$mount` can wait until that node is in the document.
   */
  protected mountNode: string | null = null;

  /**
   * A use of a recursive component: a call of its function. The parent's updates call the
   * returned function with the new values of the properties that depend on its state.
   */
  protected callComponent(
    component: ast.ComponentDeclaration,
    values: ReadonlyMap<string, string>,
    reactiveProps: ReadonlyMap<string, [string, Set<Source>]>,
    live: Live | null,
    root?: string,
    binders: ReadonlyMap<string, string> = new Map(),
  ): string {
    const name = component.name.name;
    const id = this.nextId();
    const result = `$$${lowerFirst(name)}${id}`;
    // A missing property with a default value is left undefined, so that the default applies.
    const argument = (param: ast.Parameter) =>
      values.get(param.name.name) ?? (param.defaultValue ? 'undefined' : 'null');
    const args = withoutTrailingUndefined(component.params.map(argument));
    // The functions that write bound properties into the caller and the element a ref created for
    // it, `$$root`, are given as `this`: `$$Field.call({ $$root: $$input4 }, "Name")`.
    const given = [
      ...boundParams(component).flatMap((param) => {
        const binder = binders.get(param.name.name);

        return binder === undefined ? [] : [`$$bind${upperFirst(param.name.name)}: ${binder}`];
      }),
      ...(root === undefined ? [] : [`$$root: ${root}`]),
      ...(this.browserContext && usesBrowserContext(component, (tag) => this.componentNamed(tag))
        ? [`$$ctx: ${this.browserContext}`]
        : []),
    ];
    const fn = this.functionNames.get(component) ?? `$$${name}`;
    const call =
      given.length > 0
        ? `${fn}.call({ ${given.join(', ')} }${args.map((arg) => `, ${arg}`).join('')})`
        : `${fn}(${args.join(', ')})`;

    if (!live || reactiveProps.size === 0) {
      this.line(`const [${result}] = ${call};`);

      return result;
    }

    const setter = `$$set${name}${id}`;

    this.line(`const [${result}, ${setter}] = ${call};`);

    const sources = new Set<Source>();

    for (const [, propSources] of reactiveProps.values()) {
      for (const source of propSources) sources.add(source);
    }

    const settable = component.params.filter(
      (param) => param.name.name !== 'children' && !param.rest,
    );
    const setterArgs = withoutTrailingUndefined(
      settable.map((param) => reactiveProps.get(param.name.name)?.[0] ?? argument(param)),
    );

    live.depend(sources, `${setter}(${setterArgs.join(', ')});`);

    return result;
  }

  /**
   * `bind:active={tab}`: the function that the component calls with the new value of `active`. It
   * is written in the caller, so it writes the caller's `tab` and updates what reads it there.
   */
  protected binder(target: ast.Expression): string {
    const name = `$$bind${this.nextId()}`;
    const list = target.kind === 'Identifier' ? this.loopLists.get(target.name) : undefined;
    const text = this.liveExpression(target);
    // `todos` of `bind:todos={todos}`, or the state that `bind:open={menu.open}` writes into.
    const written = [...(this.reactive?.rootSources(list ?? target) ?? [])].filter(
      (source) => source.kind === 'state',
    );
    const body = this.block(() => {
      // The item of `{for row in rows}`: a new one replaces it in the list, wherever it is now.
      if (list) {
        const items = this.liveExpression(list, POSTFIX);

        this.line(`const $$at = ${items}.indexOf(${text});`);
        this.line(`if ($$at !== -1) ${items}[$$at] = $$value;`);
      }

      this.line(`${text} = $$value;`);
      for (const name of rootsOf(target, this.shared)) {
        const listeners = this.shared.listeners.get(name)!;

        if (this.options.trace) {
          this.line(
            `$$traceReactive({ kind: "state", name: ${JSON.stringify(name)}, value: ${this.name(name)} });`,
          );
        }

        this.line(`$$changed(${listeners});`);
      }

      for (const source of written) this.line(`${this.write(source)};`);
    });

    this.line(`const ${name} = ($$value) => ${body};`);

    return name;
  }

  /** `$$bindActive?.(active);` in a function component, which gets the binders as arguments. */
  protected bindersOf(component: ast.ComponentDeclaration, reactive: Reactive): string[] {
    return boundParams(component).map((param) => {
      const binder = `$$bind${upperFirst(param.name.name)}`;

      reactive.sources.get(param.name.name)!.bound = `${binder}?.(${this.name(param.name.name)});`;

      return binder;
    });
  }

  protected abstract contextRequires(
    component: ast.ComponentDeclaration,
    name: string,
    observed?: boolean,
  ): boolean;

  protected reactiveOf(
    component: ast.ComponentDeclaration,
    props: Iterable<string>,
    observe = true,
  ): Reactive {
    const shared = new Set(this.shared.listeners.keys());

    return new Reactive(
      component,
      this.fn,
      props,
      (sourceName, kind) => {
        const id = this.nextId();
        // `$$card$price`, an argument of a decorator, is updated by `$$updateCard$price3`.
        const update = `$$update${upperFirst(sourceName.replace(/^\$\$/, ''))}${id}`;

        return {
          id,
          name: sourceName,
          kind,
          update,
          computations: [],
          dependents: [],
          writes: [],
          bound: null,
        };
      },
      shared,
      (node) =>
        observe &&
        (storeRead(node, (expression) => this.typeOf(expression)) ||
          (node.kind === 'DecoratorMember' &&
            this.contextRequires(component, node.decorator.name, true))),
    );
  }

  /**
   * `title, kind = "info"`: parameters with their default values, each name with a prefix. A tag
   * that takes the component from a value may leave out `children`: they are empty then.
   */
  protected parameters(params: readonly ast.Parameter[], prefix: string): string {
    return params
      .map((param) => {
        const name = `${prefix}${prefix ? param.name.name : this.name(param.name.name)}`;

        if (param.defaultValue) return `${name} = ${this.expression(param.defaultValue, ARROW)}`;

        return param.name.name === 'children' && !param.rest
          ? `${name} = document.createDocumentFragment()`
          : name;
      })
      .join(', ');
  }

  /** `{ title = $$title; ...updates of what reads it... }` */
  protected setterBody(props: readonly string[], reactive: Reactive): string {
    const dependents = new Set<string>();

    for (const prop of props) {
      const source = reactive.sources.get(prop);

      for (const dependent of source ? updatesOf(source) : []) dependents.add(dependent);
    }

    return this.block(() => {
      for (const prop of props) this.line(`${this.name(prop)} = $$${prop};`);
      for (const dependent of dependents) this.line(indentMore(dependent));
    });
  }

  /** `return [node, (...) => { ... }]`: the node and the function that sets the properties. */
  protected functionResult(
    result: string,
    reactive: Reactive,
    props: readonly ast.Parameter[],
  ): void {
    if (props.length === 0) {
      this.line(`return [${result}];`);

      return;
    }

    const dependents = new Set<string>();

    for (const param of props) {
      const source = reactive.sources.get(param.name.name);

      for (const dependent of source ? updatesOf(source) : []) dependents.add(dependent);
    }

    const setter = this.block(() => {
      for (const param of props) this.line(`${this.name(param.name.name)} = $$${param.name.name};`);
      for (const dependent of dependents) this.line(indentMore(dependent));
    });

    this.line(`return [${result}, (${this.parameters(props, '$$')}) => ${setter}];`);
  }

  /**
   * The value of a component property. Literals and names that the component does not redeclare
   * go into its code as they are; anything else is computed before the block into a temporary.
   */
  protected prop(attribute: ast.JsxAttribute, component: ast.ComponentDeclaration): string {
    const { value } = attribute;

    if (value === null) return 'true';
    if (value.kind === 'EventHandler') {
      const temp = this.temp();

      this.line(`const ${temp} = ${this.handler(value)};`);

      return temp;
    }

    return this.propValue(value, component);
  }

  protected propValue(value: ast.Expression, component: ast.ComponentDeclaration): string {
    // Arguments of a function component cannot be hidden by its names: they are not inlined.
    let declared = this.functionComponents.has(component)
      ? new Set<string>()
      : this.componentNames.get(component);

    if (!declared) {
      declared = declaredNames(component);
      this.componentNames.set(component, declared);
    }

    const root = rootName(value);

    if (isConstant(value) || (isSimple(value) && root !== null && !declared.has(root))) {
      return this.expression(value, ARROW);
    }

    // A function given to the component runs later, not while the markup is being created.
    const text =
      value.kind === 'ArrowFunction' || value.kind === 'FuncExpression'
        ? this.withRendering(0, () => this.expression(value, ARROW))
        : this.expression(value, ARROW);
    const temp = this.temp();

    this.line(`const ${temp} = ${text};`);

    return temp;
  }

  /**
   * `<Product {...product} />`: properties that the object has get their values from it. Later
   * attributes override them. The object is computed once, before the component's block.
   */
  protected spreadProps(
    argument: ast.Expression,
    component: ast.ComponentDeclaration,
    live: Live | null,
    values: Map<string, string>,
    reactiveProps: Map<string, [string, Set<Source>]>,
  ): void {
    const type = this.typeOf(argument);
    // Without a type, the object may have any of the properties.
    const fields =
      type && type.kind !== 'any' && type.kind !== 'unknown' ? spreadFields(type) : null;
    const params = component.params.filter(
      (param) => param.name.name !== 'children' && (fields === null || fields.has(param.name.name)),
    );

    if (params.length === 0) return;

    const object = this.propValue(argument, component);
    const sources = live?.dependencies(argument);
    const liveObject = sources && sources.size > 0 ? this.liveExpression(argument, POSTFIX) : null;

    for (const param of params) {
      const { name } = param.name;
      const read = `${object}.${name}`;

      values.set(
        name,
        fields === null && param.defaultValue
          ? `${read} ?? ${this.expression(param.defaultValue, POSTFIX)}`
          : read,
      );
      if (sources && liveObject) reactiveProps.set(name, [`${liveObject}.${name}`, sources]);
      else reactiveProps.delete(name);
    }
  }
}

/** The bound properties of a component, `bind active string`, in their order. */
export function boundParams(component: ast.ComponentDeclaration): ast.Parameter[] {
  return component.params.filter((param) => param.bind);
}
