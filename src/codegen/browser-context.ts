import type * as ast from '../ast.ts';
import { isDecoratorArgument } from '../decorators.ts';
import { hasComponentUses, usesBrowserContext } from '../browser-context.ts';
import type { Ending } from './component-helpers.ts';
import { ComponentValueEmitter } from './component-values.ts';
import type { Reactive } from './reactive.ts';

interface ContextEntry {
  readonly name: string;
  readonly reactive: boolean;
}

export abstract class BrowserContextEmitter extends ComponentValueEmitter {
  private contextId = 0;
  private providers = new Map<string, ContextEntry>();
  private requiredContext = new Map<string, ContextEntry>();

  protected override contextRequires(
    component: ast.ComponentDeclaration,
    name: string,
    observed = false,
  ): boolean {
    return (
      this.options.server !== true &&
      (component.needs?.some((need) => need.name === name) ?? false) &&
      !component.providers?.some((provider) => provider.name === name) &&
      !component.decorators.some((use) => use.name.name === name) &&
      (!observed || this.providers.get(name)?.reactive !== false)
    );
  }

  protected override decoratorValue(node: ast.DecoratorMember): string {
    const entry = this.requiredContext.get(node.decorator.name);

    return entry
      ? `${entry.reactive ? this.observedReceiver(node, entry.name) : entry.name}.${node.member.name}`
      : super.decoratorValue(node);
  }

  protected withBrowserContext(
    component: ast.ComponentDeclaration,
    ending: Ending,
    reactive: Reactive,
    emit: () => void,
  ): void {
    const saved = {
      context: this.browserContext,
      providers: this.providers,
      required: this.requiredContext,
    };

    const start = this.lines.length;
    let incoming: string | null = null;

    this.requiredContext = new Map();
    this.providers =
      ending.kind === 'function' ? new Map<string, ContextEntry>() : new Map(saved.providers);
    if (ending.kind === 'function') {
      this.browserContext = null;
      if (usesBrowserContext(component, (tag) => this.componentNamed(tag))) {
        incoming = `$$context${++this.contextId}$`;
        this.line(`const ${incoming} = this?.$$ctx;`);
        this.browserContext = incoming;
      }
    }

    try {
      this.readContext(component);

      const provided = this.provideContext(component, reactive);

      emit();
      for (const name of [provided, incoming]) {
        if (!name) continue;

        const at = this.lines.findIndex(
          (line, index) => index >= start && line.includes(`const ${name} = `),
        );

        if (at >= 0 && !this.lines.slice(at + 1).some((line) => line.includes(name))) {
          this.lines.splice(at, 1);
        }
      }
    } finally {
      this.browserContext = saved.context;
      this.providers = saved.providers;
      this.requiredContext = saved.required;
    }
  }

  private readContext(component: ast.ComponentDeclaration): void {
    for (const { name } of component.needs ?? []) {
      if (!this.contextRequires(component, name)) continue;

      const enclosing = this.providers.get(name);

      if (enclosing) {
        this.requiredContext.set(name, enclosing);
        continue;
      }

      const entry = `$$needed${++this.contextId}$`;

      this.line(
        `const ${entry} = $$need(${this.browserContext ?? 'undefined'} ?? {}, ${JSON.stringify(name)}, ${JSON.stringify(component.name.name)});`,
      );
      this.requiredContext.set(name, { name: entry, reactive: true });
    }
  }

  private provideContext(component: ast.ComponentDeclaration, reactive: Reactive): string | null {
    if (
      !component.providers?.length ||
      !hasComponentUses(component.body) ||
      !usesBrowserContext(component, (tag) => this.componentNamed(tag))
    )
      return null;

    const properties: string[] = [];

    for (const { name, fields } of component.providers) {
      const entry = `$$provided${++this.contextId}$`;
      const getters: string[] = [];
      const dependencies = new Set(
        Object.values(fields).flatMap((local) => {
          const argument = component.body.body.find(
            (node): node is ast.VariableDeclaration =>
              isDecoratorArgument(node) && node.names[0]?.name === local,
          );
          // Decorator arguments of a static inlined call have a local slot but no changing input.
          const initial = argument?.values[0];

          if (initial && reactive.dependencies(initial).size === 0) return [];

          return [
            ...reactive.dependencies({
              kind: 'Identifier',
              name: local,
              start: component.start,
              end: component.start,
            }),
          ];
        }),
      );

      for (const [key, local] of Object.entries(fields)) {
        getters.push(`get ${JSON.stringify(key)}() { return ${this.name(local)}; }`);
      }

      if (dependencies.size > 0) {
        getters.push('[$$storeListeners]: new Set()');
        reactive.depend(dependencies, `$$changed(${entry}[$$storeListeners]);`);
      }

      this.line(`const ${entry} = { ${getters.join(', ')} };`);
      this.providers.set(name, { name: entry, reactive: dependencies.size > 0 });
      properties.push(`[${JSON.stringify(name)}]: ${entry}`);
    }

    const context = `$$context${++this.contextId}$`;

    this.line(
      `const ${context} = $$provide(${this.browserContext ?? 'undefined'}, { ${properties.join(', ')} });`,
    );
    this.browserContext = context;

    return context;
  }
}
