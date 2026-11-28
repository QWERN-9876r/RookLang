import type * as ast from '../ast.ts';
import { DeclarationParser } from './declarations.ts';
import { describe, FUNCTION_BODY } from './syntax.ts';

// Decorators: their declarations `dec name(...) { ... }`, the decorators written before `comp`
// (`@html-tag` and `@visible("300px")`), and the access to their members, `@visible.shown` and
// `@visible.show()`.

export abstract class DecoratorParser extends DeclarationParser {
  /** `dec visible(margin string = "0px") { ... }`: `dec` is a keyword only here. */
  protected isDecoratorDeclaration(): boolean {
    return this.checkWord('dec') && this.peek(1).kind === 'Identifier';
  }

  protected override parseDecoratorDeclaration(
    start: number,
    exported: boolean,
  ): ast.DecoratorDeclaration {
    this.requireMarkup('decorators are');

    const keyword = this.next();

    if (!this.context.topLevel) {
      this.error(
        'decorators can only be declared at the top level of a module',
        keyword.start,
        keyword.end,
      );
    }

    const name = this.parseIdentifier('decorator name');
    // `dec http(public request Request)`: the parameter is a public member too.
    const params = this.parseParams(false, { defaults: true, properties: 'public' });
    const needs = this.parseNeeds();
    const includes = this.parseIncludes();
    const body = this.withContext(
      { ...FUNCTION_BODY, inComponent: true, inAsync: this.server },
      () => this.parseDecoratorBody(),
    );

    return {
      kind: 'DecoratorDeclaration',
      exported,
      name,
      params,
      needs,
      includes,
      body,
      ...this.span(start),
    };
  }

  protected override parseStore(start: number, exported: boolean): ast.StoreDeclaration {
    this.requireMarkup('stores are');

    const keyword = this.next();

    if (!this.context.topLevel)
      this.error('declare stores at the top level of a module', keyword.start, keyword.end);
    if (this.server)
      this.error('declare reactive stores in a browser module', keyword.start, keyword.end);

    const name = this.parseIdentifier('store name');
    const params = this.parseParams(false);
    const body = this.withContext({ ...FUNCTION_BODY, inComponent: true }, () =>
      this.parseDecoratorBody(),
    );

    for (const statement of body.body) {
      if (statement.kind === 'FuncDeclaration') continue;
      if (statement.kind === 'VariableDeclaration' && statement.keyword !== 'ref') continue;
      this.error(
        'a store body declares variables and functions; put setup in an initializer',
        statement.start,
        statement.end,
      );
    }

    return { kind: 'StoreDeclaration', name, params, body, exported, ...this.span(start) };
  }

  /** `needs cart, auth` after the parameters: `needs` is a keyword only here. */
  protected override parseNeeds(): ast.Identifier[] {
    if (!this.checkWord('needs')) return [];
    if (this.peek(1).kind !== 'Identifier') {
      this.fail('"needs" is followed by the decorators this one uses, e.g. needs cart');
    }

    this.next();

    const needs = [this.parseIdentifier('decorator name')];

    while (this.accept(',')) needs.push(this.parseIdentifier('decorator name'));

    return needs;
  }

  /** `includes visible(margin), cart` after `needs`: `includes` is a keyword only here. */
  protected parseIncludes(): ast.DecoratorUse[] {
    if (!this.checkWord('includes')) return [];
    if (this.peek(1).kind !== 'Identifier') {
      this.fail('"includes" is followed by the decorators this one applies, e.g. includes cart');
    }

    this.next();

    const includes = [this.parseIncluded()];

    while (this.accept(',')) includes.push(this.parseIncluded());

    return includes;
  }

  /** `visible(margin)` or `cart`: like a decorator before `comp`, without the `@`. */
  protected parseIncluded(): ast.DecoratorUse {
    const name = this.parseIdentifier('decorator name');
    const args = this.check('(') ? this.parseArguments() : [];
    const spread = args.find((arg) => arg.kind === 'SpreadElement');

    if (spread) {
      this.error('arguments of a decorator cannot be spread', spread.start, spread.end);
    }

    return {
      kind: 'DecoratorUse',
      name,
      arguments: args.filter((arg) => arg.kind !== 'SpreadElement'),
      ...this.span(name.start),
    };
  }

  /** Like the body of a component, but `state`, `const` and `func` may be `public`. */
  protected parseDecoratorBody(): ast.BlockStatement {
    const start = this.expect('{').start;
    const body: ast.Statement[] = [];

    this.parseSeparated(
      () => this.check('}'),
      () => {
        if (this.isPublicModifier()) body.push(this.parsePublicMember());
        else if (this.server && this.check('return')) {
          // On the server the wrapper runs in the async function of the component, as the body
          // does: `return (page Content<Html>) => { const value, err = try await page() ... }`.
          const wrapperAt = this.peek(1).start;

          body.push(this.withContext({ wrapperAt }, () => this.parseComponentStatement()));
        } else body.push(this.parseComponentStatement());
      },
    );
    this.expect('}');

    return { kind: 'BlockStatement', body, ...this.span(start) };
  }

  /** `public` followed by a declaration; `public = 1` assigns a variable named `public`. */
  protected isPublicModifier(): boolean {
    const next = this.peek(1).kind;

    return (
      this.checkWord('public') &&
      (next === 'Identifier' ||
        next === 'let' ||
        next === 'const' ||
        next === 'func' ||
        next === 'async')
    );
  }

  protected parsePublicMember(): ast.VariableDeclaration | ast.FuncDeclaration {
    const modifier = this.next();

    if (this.check('func') || this.check('async')) {
      const declaration = this.parseFuncDeclaration(modifier.start, false);

      declaration.isPublic = true;

      return declaration;
    }

    if (
      !this.check('const') &&
      !this.check('let') &&
      !this.isStateDeclaration() &&
      !this.isRefDeclaration()
    ) {
      this.fail(
        `only state, derived, const, ref and func can be public, not ${describe(this.peek())}`,
      );
    }

    const declaration = this.parseVariableDeclaration(modifier.start, false);

    this.endStatement();
    if (declaration.keyword === 'let') {
      this.error(
        'a decorator has no "public let": a value that changes and is read outside is a state, one that does not change is a const',
        modifier.start,
        declaration.end,
      );
    }

    declaration.isPublic = true;

    return declaration;
  }

  /**
   * The decorators before `comp`: `@html-tag` first, then the others in the order they apply.
   * Each is on its own line or followed by the next one.
   */
  protected override parseDecorated(start: number, exported: boolean): ast.ComponentDeclaration {
    this.requireMarkup('decorators are');

    let htmlTag: ast.HtmlTag | null = null;
    const decorators: ast.DecoratorUse[] = [];

    while (this.check('@')) {
      if (this.isHtmlTag()) {
        const node = this.parseHtmlTag();

        if (htmlTag) {
          this.error('@html-tag is written once', node.start, node.end);
        } else if (decorators.length > 0) {
          this.error(
            '@html-tag must be the first decorator: the element is built from what the others give',
            node.start,
            node.end,
          );
        }

        htmlTag ??= node;
      } else {
        decorators.push(this.parseDecoratorUse());
      }

      // A line break after the decorator inserted a semicolon.
      if (this.isImplicitSemicolon()) this.next();
    }

    const isExported = this.accept('export') || exported;

    if (!this.check('comp')) {
      this.fail(
        `decorators are written before a component, as in @${decorators[0]?.name.name ?? 'html-tag'} comp MainPage() { ... }`,
      );
    }

    return this.parseComponent(start, isExported, htmlTag, decorators);
  }

  protected isHtmlTag(): boolean {
    return (
      this.peek(1).kind === 'Identifier' &&
      this.peek(1).text === 'html' &&
      this.peek(2).kind === '-' &&
      this.peek(3).kind === 'Identifier' &&
      this.peek(3).text === 'tag'
    );
  }

  /** `@html-tag` or `@html-tag("app-page")`. */
  protected parseHtmlTag(): ast.HtmlTag {
    const at = this.expect('@');

    this.next();
    this.next();
    this.next();

    let name: ast.StringLiteral | null = null;

    if (this.accept('(')) {
      name = this.parseStringLiteral('tag name');
      this.expect(')');
    }

    return { kind: 'HtmlTag', name, ...this.span(at.start) };
  }

  /** `@visible("300px")` or `@visible`: the arguments are positional, as in a call. */
  protected parseDecoratorUse(): ast.DecoratorUse {
    const at = this.expect('@');

    return { ...this.parseIncluded(), ...this.span(at.start) };
  }

  /** `@visible.show`: a member of a decorator; a statement may start with it. */
  protected isDecoratorMember(): boolean {
    return this.check('@') && this.peek(1).kind === 'Identifier' && this.peek(2).kind === '.';
  }

  protected parseDecoratorMember(): ast.DecoratorMember {
    this.requireMarkup('decorators are');

    const at = this.expect('@');
    const decorator = this.parseIdentifier('decorator name');

    this.expect('.', '"." and a member, e.g. @visible.show()');

    const member = this.parsePropertyName('member name');

    return { kind: 'DecoratorMember', decorator, member, ...this.span(at.start) };
  }

  /** `get(@visible.shown)`, the old way to read a member: reported, and read as the member. */
  protected isDecoratorGet(): boolean {
    return this.checkWord('get') && this.peek(1).kind === '(' && this.peek(2).kind === '@';
  }

  protected parseDecoratorGet(): ast.DecoratorMember {
    const start = this.next().start;

    const open = this.expect('(');

    const target = this.parseDecoratorMember();
    const { decorator, member } = target;
    const close = this.expect(')');
    const clean =
      /^get\s*$/.test(this.source.slice(start, open.start)) &&
      !this.source.slice(open.end, target.start).trim() &&
      !this.source.slice(target.end, close.start).trim();

    this.deprecate(
      'deprecated-decorator-get',
      `get() around a decorator member is deprecated: write @${decorator.name}.${member.name}`,
      start,
      close.end,
      clean
        ? {
            title: 'Read the decorator member directly',
            edit: { start, end: close.end, text: this.source.slice(target.start, target.end) },
          }
        : undefined,
    );

    return target;
  }
}
