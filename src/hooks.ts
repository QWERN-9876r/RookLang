import type * as ast from './ast.ts';
import { renamer } from './decorator-copy.ts';
import { trackReactiveArgument } from './decorators.ts';
import type { Diagnostic } from './diagnostics.ts';
import { declaredIn, topLevelNames } from './names.ts';
import { mapReturns } from './returns.ts';

type Members = ReadonlyMap<string, ast.Identifier>;
type Report = (node: ast.Node, message: string) => void;

const unusedHooks = new WeakMap<ast.Program, ast.ComponentDeclaration[]>();

/** Give unused declarations the same type checks as the bodies that are instantiated. */
export function checkUnusedHooks(program: ast.Program): ast.Program {
  const checks = unusedHooks.get(program);

  return checks?.length ? { ...program, body: [...program.body, ...checks] } : program;
}

/** Hook declarations and their result records are compile-time constructs. */
export function lowerHooks(
  program: ast.Program,
  diagnostics: Diagnostic[],
  server: boolean,
): ast.Program {
  const hooks = program.body.filter((node) => node.kind === 'HookDeclaration');

  if (hooks.length === 0) return program;

  const report: Report = ({ start, end }, message) => diagnostics.push({ start, end, message });
  const lowering = new HookLowering(report, server);

  for (const node of program.body) {
    if (node.kind === 'ComponentDeclaration') lowering.moduleNames.add(node.name.name);
  }

  for (const name of topLevelNames(program)) lowering.moduleNames.add(name);
  for (const hook of hooks) lowering.declare(hook);

  const body = program.body.flatMap((node) => {
    if (node.kind === 'HookDeclaration') return [];
    if (node.kind === 'ComponentDeclaration') return [lowering.component(node)];

    return [lowering.outsideComponent(node)];
  });

  const lowered = { ...program, body };

  unusedHooks.set(lowered, lowering.unused());

  return lowered;
}

interface Hook {
  node: ast.HookDeclaration;
  statements: ast.Statement[];
  result: ast.ObjectLiteral | undefined;
}

class HookLowering {
  readonly moduleNames = new Set<string>();
  private readonly hooks = new Map<string, Hook>();
  private readonly active = new Set<Hook>();
  private readonly used = new Set<Hook>();
  private nextId = 0;

  private readonly report: Report;

  private readonly server: boolean;

  constructor(report: Report, server: boolean) {
    this.report = report;
    this.server = server;
  }

  declare(node: ast.HookDeclaration): void {
    const { name } = node.name;

    if (this.hooks.has(name) || this.moduleNames.has(name)) {
      this.report(
        node.name,
        `"${name}" is already declared in this module; give the hook a different name`,
      );
    }

    const last = node.body.body.at(-1);
    const value =
      last?.kind === 'ReturnStatement' && last.values.length === 1 ? last.values[0] : null;
    const result = value?.kind === 'ObjectLiteral' ? value : undefined;
    const statements = result ? node.body.body.slice(0, -1) : node.body.body;

    if (!result)
      this.report(last ?? node, 'end the hook with a record of its members, e.g. return { count }');
    if (result) {
      mapReturns(statements, (early) => {
        this.report(early, 'return the hook members once, at the end of its body');

        return [early];
      });
    }

    this.hooks.set(name, { node, statements, result });
  }

  unused(): ast.ComponentDeclaration[] {
    const checks: ast.ComponentDeclaration[] = [];

    for (const hook of this.hooks.values()) {
      if (this.used.has(hook)) continue;

      const { node } = hook;
      const { start, end } = node;
      const span = { start, end };
      const params = node.params.map((param, index) => ({
        ...param,
        name: { ...param.name, name: `$$hookParam${index}` },
      }));
      const args = params.map((param) => param.name);
      const body: ast.Statement[] = [];

      this.expand(
        hook,
        { kind: 'CallExpression', callee: node.name, arguments: args, optional: false, ...span },
        args,
        node.name,
        new Set(),
        body,
      );
      body.push({
        kind: 'ReturnStatement',
        values: [
          {
            kind: 'ElementExpression',
            tag: null,
            value: null,
            attributes: [],
            children: [],
            ...span,
          },
        ],
        ...span,
      });
      checks.push({
        kind: 'ComponentDeclaration',
        name: { ...node.name, name: `$$checkHook$${node.name.name}` },
        params,
        body: { ...node.body, body },
        exported: false,
        htmlTag: null,
        decorators: [],
        ...span,
      });
    }

    return checks;
  }

  component(node: ast.ComponentDeclaration): ast.ComponentDeclaration {
    const names = new Set([
      ...node.params.map((param) => param.name.name),
      ...declaredIn(node.body.body),
    ]);
    const aliases = new Map<string, Members>();
    const body = this.expandBody(node.body.body, names, aliases);

    return { ...node, body: { ...node.body, body } };
  }

  outsideComponent(node: ast.Statement): ast.Statement {
    return this.references(new Map(), new Set())(node, new Set());
  }

  private expandBody(
    statements: readonly ast.Statement[],
    names: ReadonlySet<string>,
    aliases: Map<string, Members>,
  ): ast.Statement[] {
    const body: ast.Statement[] = [];
    const copy = this.references(aliases, names);
    const declarations = declaredIn(statements);

    for (const statement of statements) {
      const call = statement.kind === 'VariableDeclaration' ? statement.values[0] : undefined;
      const callee =
        call?.kind === 'CallExpression' && call.callee.kind === 'Identifier'
          ? call.callee
          : undefined;
      const hook = callee && !names.has(callee.name) ? this.hooks.get(callee.name) : undefined;

      if (
        hook &&
        call?.kind === 'CallExpression' &&
        statement.kind === 'VariableDeclaration' &&
        statement.keyword === 'const' &&
        statement.names.length === 1 &&
        statement.values.length === 1 &&
        !statement.type &&
        !call.optional &&
        !call.typeArgs
      ) {
        const alias = statement.names[0]!;

        if (
          alias.name === '_' ||
          declarations.indexOf(alias.name) !== declarations.lastIndexOf(alias.name) ||
          aliases.has(alias.name)
        ) {
          this.report(alias, 'give each hook instance its own name');
        }

        const args = call.arguments.map((arg) => copy(arg, new Set()));

        aliases.set(alias.name, this.expand(hook, call, args, alias, names, body));
      } else {
        body.push(copy(statement, new Set()));
      }
    }

    return body;
  }

  private expand(
    hook: Hook,
    call: ast.CallExpression,
    args: ast.CallExpression['arguments'],
    alias: ast.Identifier,
    callerNames: ReadonlySet<string>,
    body: ast.Statement[],
  ): Members {
    const members = new Map<string, ast.Identifier>();

    if (this.active.has(hook)) {
      this.report(call.callee, 'hooks cannot call themselves, directly or through another hook');

      return members;
    }

    const { node } = hook;

    if (args.length !== node.params.length || args.some((arg) => arg.kind === 'SpreadElement')) {
      this.report(
        call,
        `hook "${node.name.name}" takes ${node.params.length} positional arguments; pass them explicitly`,
      );

      return members;
    }

    this.used.add(hook);

    const prefix = `$$hook${++this.nextId}$${alias.name}$`;
    const locals = [...node.params.map((param) => param.name.name), ...declaredIn(hook.statements)];
    const renamed = new Map(locals.map((name) => [name, `${prefix}${name}`]));
    const captured = new Set<string>();
    const copy = renamer(renamed, undefined, {}, (part, hidden) => {
      if (
        part.kind === 'Identifier' &&
        callerNames.has(part.name) &&
        !renamed.has(part.name) &&
        !hidden.has(part.name)
      )
        captured.add(part.name);

      return undefined;
    });
    const nestedAliases = new Map<string, Members>();
    const nestedNames = new Set([...callerNames, ...renamed.values()]);

    node.params.forEach((param, index) => {
      const declaration: ast.VariableDeclaration = {
        kind: 'VariableDeclaration',
        keyword: this.server ? 'const' : 'state',
        names: [{ ...param.name, name: renamed.get(param.name.name)! }],
        type: param.type,
        values: [args[index] as ast.Expression],
        body: null,
        exported: false,
        isPublic: false,
        start: call.start,
        end: call.end,
      };

      if (!this.server) trackReactiveArgument(declaration);
      body.push(declaration);
    });

    this.active.add(hook);
    body.push(
      ...this.expandBody(
        hook.statements.map((statement) => copy(statement, new Set())),
        nestedNames,
        nestedAliases,
      ),
    );
    this.active.delete(hook);

    const resolve = this.references(nestedAliases, nestedNames);
    const declared = new Set(renamed.values());

    for (const fields of nestedAliases.values()) {
      for (const field of fields.values()) declared.add(field.name);
    }

    for (const property of hook.result?.properties ?? []) {
      const value =
        property.kind === 'Property'
          ? resolve(copy(property.value, new Set()), new Set())
          : undefined;

      if (
        property.kind !== 'Property' ||
        property.key.kind !== 'Identifier' ||
        value?.kind !== 'Identifier' ||
        !declared.has(value.name)
      ) {
        this.report(property, 'return a local member of the hook, e.g. return { count }');

        continue;
      }

      if (members.has(property.key.name))
        this.report(property.key, 'give each hook member a different name');
      members.set(property.key.name, value);
    }

    for (const name of captured) {
      this.report(
        alias,
        `"${name}" in hook "${node.name.name}" is shadowed here; rename the component binding`,
      );
    }

    return members;
  }

  private references(aliases: ReadonlyMap<string, Members>, names: ReadonlySet<string>) {
    return renamer(new Map(), undefined, {}, (node, hidden) => {
      if (
        node.kind === 'MemberExpression' &&
        node.object.kind === 'Identifier' &&
        !hidden.has(node.object.name)
      ) {
        const members = aliases.get(node.object.name);

        if (members) {
          const member = members.get(node.property.name);

          if (member && !node.optional) return { ...node.property, name: member.name };

          this.report(
            node.property,
            `use a declared member of hook instance "${node.object.name}" with direct member access`,
          );

          return node;
        }
      }

      if (node.kind === 'Identifier' && aliases.has(node.name) && !hidden.has(node.name)) {
        this.report(node, `use a member of hook instance "${node.name}", e.g. ${node.name}.count`);
      }

      if (
        node.kind === 'CallExpression' &&
        node.callee.kind === 'Identifier' &&
        this.hooks.has(node.callee.name) &&
        !names.has(node.callee.name) &&
        !hidden.has(node.callee.name)
      ) {
        this.report(
          node.callee,
          `call the hook at the top level of a component or another hook, as const instance = ${node.callee.name}(...)`,
        );
      }

      return undefined;
    });
  }
}
