import type * as ast from '../ast.ts';
import { ownStatements } from '../checker/helpers.ts';
import type { Type } from '../checker/types.ts';
import { wrappedMarkup } from '../decorators.ts';
import { containsReturn, returnedMarkup } from '../recursion.ts';
import { forEachChild } from '../walk.ts';
import type { Live, Source } from './live.ts';
import { readsObserved, type ObservedRead } from './store-reads.ts';
import { calledNames, readNames, rootName, writeTargets } from './mutations.ts';

// Reactivity of components: which markup depends on which state, and which code changes it.

export { Block, type Live, type Source, type Write, updatesOf } from './live.ts';

const EMPTY: ReadonlySet<Source> = new Set();

/**
 * The reactivity of one inlined component. The analysis goes by names: a local variable that
 * has the name of a state variable can only cause extra updates, never a missed one.
 */
export class Reactive implements Live {
  readonly sources = new Map<string, Source>();
  readonly observer: Source | null;
  private readonly observed: ObservedRead;
  private readonly observationSlots = new Map<ast.Node, number>();
  /** The function context the body runs in; code in other functions runs later. */
  readonly setup: unknown;
  /** Markup declared at the top level of the body, `const input = <input />`: created once. */
  readonly topLevel = new Set<ast.ElementExpression>();
  /** Variables that refer into a source's value: `for todo in todos`, `todos.map(t => ...)`. */
  private readonly aliases = new Map<string, Set<Source>>();
  /** Local functions: what they read counts where they are mentioned. */
  private readonly functions = new Map<string, ast.Node>();
  /** Local functions that the live markup calls: they run while it is created and updated. */
  private readonly renderFunctions = new Set<ast.Node>();

  constructor(
    component: ast.ComponentDeclaration,
    setup: unknown,
    props: Iterable<string>,
    createSource: (name: string, kind: Source['kind']) => Source,
    shared: ReadonlySet<string> = new Set(),
    observed: ObservedRead = () => false,
  ) {
    this.setup = setup;
    this.observed = observed;
    this.observer = readsObserved(component.body, observed, false)
      ? createSource('$$observed', 'shared')
      : null;
    if (this.observer) this.sources.set(this.observer.name, this.observer);

    // State of the module that the component reads; its own names, set after, hide it.
    const read = new Set<string>();

    readNames(component, read);
    for (const name of read) {
      if (shared.has(name)) this.sources.set(name, createSource(name, 'shared'));
    }

    for (const name of props) this.sources.set(name, createSource(name, 'prop'));
    // A bound property changes as state does, whether the parent sets it or not.
    for (const param of component.params) {
      if (param.bind) this.sources.set(param.name.name, createSource(param.name.name, 'state'));
    }

    // Markup declared after an early return may never be created, so it is not updated.
    let returned = false;

    for (const statement of component.body.body) {
      if (statement.kind === 'VariableDeclaration') {
        for (const name of statement.names) {
          if (statement.keyword === 'state' && name.name !== '_') {
            this.sources.set(name.name, createSource(name.name, 'state'));
          }
        }

        const [value] = statement.values;

        if (statement.names.length === 1 && value?.kind === 'ElementExpression' && !returned) {
          this.topLevel.add(value);
        }

        if (
          statement.keyword === 'const' &&
          statement.names.length === 1 &&
          (value?.kind === 'ArrowFunction' || value?.kind === 'FuncExpression')
        ) {
          this.functions.set(statement.names[0]!.name, value);
        }
      } else if (statement.kind === 'FuncDeclaration') {
        this.functions.set(statement.name.name, statement);
      }

      returned ||= containsReturn(statement);
    }

    this.findAliases(component.body);

    const markup: ast.Node[] = [
      ...this.topLevel,
      ...returnedMarkup(component),
      ...wrappedMarkup(component),
    ];
    const seen = new Set<string>();
    // A function the markup only gives away, `act={copy}`, runs later and keeps its updates.
    const visit = (node: ast.Node, body = false): void => {
      const names = new Set<string>();

      if (body) forEachChild(node, (child) => calledNames(child, names));
      else calledNames(node, names);
      for (const name of names) {
        const fn = this.functions.get(name);

        if (!fn || seen.has(name)) continue;
        seen.add(name);
        this.renderFunctions.add(fn);
        visit(fn, true);
      }
    };

    markup.forEach((node) => visit(node));
  }

  /** Whether a statement of the body declares a function that the live markup calls. */
  declaresRenderFunction(node: ast.Statement): boolean {
    if (node.kind === 'FuncDeclaration') return this.renderFunctions.has(node);

    const [value] = node.kind === 'VariableDeclaration' ? node.values : [];

    return value !== undefined && this.renderFunctions.has(value);
  }

  /** Adds a statement that computes a `derived` value again when the sources change. */
  compute(sources: ReadonlySet<Source>, statement: string): void {
    for (const source of sources) source.computations.push(statement);
  }

  depend(sources: ReadonlySet<Source>, statement: string): void {
    for (const source of sources) {
      if (!source.dependents.includes(statement)) source.dependents.push(statement);
    }
  }

  ownIndex(source: Source): number {
    return source.dependents.length;
  }

  /**
   * Sources whose values an expression reads, directly or through local functions. `read` finds
   * the names that the node itself reads.
   */
  dependencies(node: ast.Node, read = readNames): Set<Source> {
    const found = new Set<Source>();
    const seen = new Set<string>();
    const visit = (node: ast.Node, read: typeof readNames): void => {
      const names = new Set<string>();

      read(node, names);
      if (this.observer && readsObserved(node, this.observed)) found.add(this.observer);
      for (const name of names) {
        if (seen.has(name)) continue;
        seen.add(name);

        const source = this.sources.get(name);

        if (source) found.add(source);
        for (const aliased of this.aliases.get(name) ?? EMPTY) found.add(aliased);

        const fn = this.functions.get(name);

        if (fn) visit(fn, readNames);
      }
    };

    visit(node, read);

    return found;
  }

  observation(node: ast.Node, receiver: string, owner: string | null): string {
    if (!this.observer || !this.observed(node)) return receiver;

    let slot = this.observationSlots.get(node);

    if (slot === undefined) {
      slot = this.observationSlots.size;
      this.observationSlots.set(node, slot);
    }

    return `${this.observer.name}(${slot}, ${receiver}${owner ? `, ${owner}` : ''})`;
  }

  /** `state` variables that a statement changes, by assignment, `++` or a method like `push`. */
  writtenBy(node: ast.Node, typeOf: (node: ast.Expression) => Type | undefined): Set<Source> {
    const found = new Set<Source>();

    for (const target of writeTargets(node, typeOf)) {
      for (const source of this.rootSources(target)) {
        if (source.kind === 'state') found.add(source);
      }
    }

    return found;
  }

  /** Sources whose value `node` refers into: `todos`, `todos[i].tags`, `todos.find(...)`. */
  rootSources(node: ast.Expression): ReadonlySet<Source> {
    const name = rootName(node);

    if (name === null) return EMPTY;

    const source = this.sources.get(name);

    return source ? new Set([source]) : (this.aliases.get(name) ?? EMPTY);
  }

  /** Repeats until nothing changes, since an alias of an alias is an alias too. */
  private findAliases(body: ast.BlockStatement): void {
    let changed = true;
    const add = (name: string, sources: ReadonlySet<Source>) => {
      if (name === '_' || this.sources.has(name)) return;

      let set = this.aliases.get(name);

      for (const source of sources) {
        if (set?.has(source)) continue;
        set ??= new Set();
        set.add(source);
        this.aliases.set(name, set);
        changed = true;
      }
    };
    // In markup, a loop index and a `const` change with what they are computed from.
    let inMarkup = false;
    const visit = (node: ast.Node): void => {
      switch (node.kind) {
        case 'JsxStatementContainer': {
          const saved = inMarkup;

          inMarkup = true;
          visit(node.statement);
          inMarkup = saved;

          return;
        }

        case 'FuncExpression':
        case 'ArrowFunction': {
          const saved = inMarkup;

          inMarkup = false;
          forEachChild(node, visit);
          inMarkup = saved;

          return;
        }

        case 'ForInStatement':
          add(node.value.name, this.rootSources(node.iterable));
          if (node.key && inMarkup) add(node.key.name, this.dependencies(node.iterable));
          // With a key, the block of an item may get another object with the same key.
          if (node.withKey && inMarkup) add(node.value.name, this.dependencies(node.iterable));
          break;

        case 'VariableDeclaration':
          // `derived first { return todos[0] }` points into what it returns.
          if (node.body) {
            const name = node.names[0]!.name;

            add(name, this.dependencies(node.body));
            for (const statement of ownStatements(node.body.body)) {
              if (statement.kind !== 'ReturnStatement') continue;
              for (const value of statement.values) add(name, this.rootSources(value));
            }
          }

          node.names.forEach((name, i) => {
            const value =
              node.values.length === node.names.length ? node.values[i] : node.values[0];

            if (!value) return;
            add(name.name, this.rootSources(value));
            // A derived value changes with all it is computed from.
            if (inMarkup || node.keyword === 'derived') add(name.name, this.dependencies(value));
          });
          break;

        case 'CallExpression': {
          if (node.callee.kind !== 'MemberExpression') break;

          const sources = this.rootSources(node.callee.object);

          if (sources.size === 0) break;
          for (const arg of node.arguments) {
            if (arg.kind === 'ArrowFunction' || arg.kind === 'FuncExpression') {
              for (const param of arg.params) add(param.name.name, sources);
            }
          }

          break;
        }

        default:
          break;
      }

      forEachChild(node, visit);
    };

    while (changed) {
      changed = false;
      visit(body);
    }
  }
}
