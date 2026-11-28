import type * as ast from '../ast.ts';
import { ComponentEmitter } from './components.ts';
import { resolveMarkers } from './updates.ts';

export abstract class StoreEmitter extends ComponentEmitter {
  protected override writeStatement(node: ast.Statement): void {
    if (node.kind !== 'StoreDeclaration') {
      super.writeStatement(node);

      return;
    }

    this.withFunction('none', node.params, () => this.store(node));
  }

  private store(node: ast.StoreDeclaration): void {
    const component: ast.ComponentDeclaration = {
      ...node,
      kind: 'ComponentDeclaration',
      decorators: [],
      htmlTag: null,
    };
    const reactive = this.reactiveOf(component, [], false);
    const listeners = `$$storeListeners${this.nextId()}`;

    for (const source of reactive.sources.values()) {
      if (source.kind === 'state') source.dependents.push(`$$changed(${listeners});`);
    }

    const body = this.inComponent(reactive, null, () =>
      this.block(() => {
        this.line(`const ${listeners} = new Set();`);
        this.blockStatements(node.body.body, () => {
          this.updateFunctions(null, reactive);

          const members = node.body.body.flatMap((member) => {
            if (member.kind === 'FuncDeclaration' && member.isPublic) {
              const name = this.name(member.name.name);

              return [name === member.name.name ? name : `${member.name.name}: ${name}`];
            }

            if (member.kind !== 'VariableDeclaration' || !member.isPublic) return [];

            return member.names
              .filter(({ name }) => name !== '_')
              .map(({ name }) => `get ${name}() { return ${this.name(name)}; }`);
          });

          this.line('return {');
          for (const member of members) this.line(`  ${member},`);
          this.line(`  [$$storeListeners]: ${listeners},`);
          this.line('};');
        });
      }),
    );

    this.line(
      `${node.exported ? 'export ' : ''}function ${this.name(node.name.name)}(${this.params(node.params)}) ${resolveMarkers(body, reactive, this.options.trace)}`,
    );
  }
}
