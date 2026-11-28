import type * as ast from '../ast.ts';
import type { TextEdit } from '../diagnostics.ts';
import { ClassParser } from './classes.ts';
import { describe } from './syntax.ts';

// Types: `?T`, `T[]`, `queue T`, `topic T`, unions, literal types, function, component and object types, type arguments.

/** `iterator: true` for the parameters of an iterator: one, named `yield`. */
function iterator(names: readonly string[]): { iterator?: boolean } {
  return names.length === 1 && names[0] === 'yield' ? { iterator: true } : {};
}

export abstract class TypeParser extends ClassParser {
  /** `<number, string>` after the name of a generic type. */
  protected override parseTypeArgs(): ast.TypeNode[] {
    if (!this.accept('<')) return [];

    const args = [this.parseType()];

    while (this.accept(',')) args.push(this.parseType());
    this.expectTypeClose('">" after the type arguments');

    return args;
  }

  protected override canStartType(offset = 0): boolean {
    switch (this.peek(offset).kind) {
      case 'Identifier':
      case '[':
      case '?':
      case 'func':
      case 'comp':
      case 'chan':
      case '<-':
      case '{':
      case '(':
      case 'String':
      case 'Number':
      case 'true':
      case 'false':
        return true;

      default:
        return false;
    }
  }

  /** A type, possibly a union: `string | number`. */
  protected override parseType(): ast.TypeNode {
    const start = this.peek().start;
    const first = this.parsePrimaryType();

    if (!this.check('|')) return first;

    const types = [first];

    while (this.accept('|')) types.push(this.parsePrimaryType());

    return { kind: 'UnionType', types, ...this.span(start) };
  }

  protected parsePrimaryType(): ast.TypeNode {
    const start = this.peek().start;

    switch (this.peek().kind) {
      case '(':
        return this.arrays(start, this.parseParenthesizedType());

      case 'String': {
        const value = this.parseStringLiteral();

        return this.arrays(start, { kind: 'LiteralType', value, ...this.span(start) });
      }

      case 'Number':
      case 'true':
      case 'false': {
        const value = this.parsePrimary() as ast.NumberLiteral | ast.BooleanLiteral;

        return this.arrays(start, { kind: 'LiteralType', value, ...this.span(start) });
      }

      case '?': {
        this.next();

        const type = this.parsePrimaryType();

        return { kind: 'NullableType', type, ...this.span(start) };
      }

      case '[': {
        const open = this.next();
        const close = this.expect(']', '"]"');
        const elementStart = this.peek().start;
        const firstWarning = this.warnings.length;
        const element = this.parsePrimaryType();
        const span = this.span(start);
        const nested = this.warnings.slice(firstWarning);
        const cleanPrefix =
          this.source.slice(open.end, close.start).trim() === '' &&
          this.source.slice(close.end, elementStart).trim() === '';
        const edits = nested.flatMap(({ fix }) => (fix ? [fix.edit] : []));
        const text =
          cleanPrefix && edits.length === nested.length
            ? replacedType(this.source, elementStart, span.end, edits)
            : undefined;
        const wraps =
          element.start === elementStart &&
          (element.kind === 'NullableType' ||
            element.kind === 'FuncType' ||
            element.kind === 'ChanType' ||
            element.kind === 'QueueType' ||
            element.kind === 'TopicType' ||
            element.kind === 'ComponentType');
        const replacement = text === undefined ? undefined : (wraps ? `(${text})` : text) + '[]';
        const short = replacement && replacement.length <= 80 && !/[\r\n]/.test(replacement);

        this.deprecate(
          'deprecated-prefix-array',
          short
            ? `prefix array types are deprecated: write ${replacement}`
            : 'prefix array types are deprecated: write the brackets after the element type, e.g. string[]',
          start,
          span.end,
          replacement === undefined
            ? undefined
            : {
                title: 'Move brackets after the element type',
                edit: { ...span, text: replacement },
              },
        );

        return { kind: 'ArrayType', element, ...span };
      }

      // The parameters may have names, as in Go; `func(yield func(T) bool)` is an iterator.
      case 'func': {
        this.next();
        this.expect('(');

        const names: string[] = [];
        const params = this.groupParams(
          this.parseList(')', () => this.parseParamType(names)),
          names,
        );
        const rest = this.restOf(params, names);
        const results = this.parseResults();

        return {
          kind: 'FuncType',
          params,
          ...(rest ? { rest } : {}),
          results,
          ...iterator(names),
          ...this.span(start),
        };
      }

      // `chan T`, `chan<- T` that only sends, `<-chan T` that only receives.
      case 'chan': {
        this.next();

        const direction = this.accept('<-') ? 'send' : 'both';
        const element = this.parsePrimaryType();

        return { kind: 'ChanType', element, direction, ...this.span(start) };
      }

      case '<-': {
        this.next();
        this.expect('chan', '"chan" after "<-": a channel that only receives is <-chan T');

        const element = this.parsePrimaryType();

        return { kind: 'ChanType', element, direction: 'receive', ...this.span(start) };
      }

      // `comp(title string)`: the names are those of the attributes, so they are required.
      case 'comp': {
        this.requireMarkup('components are');
        this.next();

        const params = this.parseParams(false);
        // On the server the type may write what the component gives: `comp(id string) User[]`.
        const result = this.server && this.canStartType() ? this.parseType() : undefined;

        return {
          kind: 'ComponentType',
          params,
          ...(result ? { result } : {}),
          ...this.span(start),
        };
      }

      case '{': {
        const members = this.parseTypeMembers();

        return this.arrays(start, { kind: 'ObjectType', members, ...this.span(start) });
      }

      // `queue number` and `topic number`: `queue` and `topic` are types of their own only before
      // the type of their values, so that they stay names elsewhere.
      default: {
        if (this.checkWord('queue') && this.canStartType(1)) {
          this.next();

          const element = this.parsePrimaryType();

          return { kind: 'QueueType', element, ...this.span(start) };
        }

        if (this.checkWord('topic') && this.canStartType(1)) {
          this.next();

          const element = this.parsePrimaryType();

          return { kind: 'TopicType', element, ...this.span(start) };
        }

        const name = this.parseIdentifier('type');
        const typeArgs = this.parseTypeArgs();

        return this.arrays(start, { kind: 'TypeReference', name, typeArgs, ...this.span(start) });
      }
    }
  }

  /**
   * `string[]`, `number[][]`: the arrays of a type. `[]` belongs to the type just before it, so
   * the types written with a word or a sign before them take it inside: `?string[]` is an array or
   * null, `func() number[]` gives an array, and `(?string)[]` is an array of nullable strings. It
   * is on the line of the type, since a line may start with an array literal.
   */
  private arrays(start: number, type: ast.TypeNode): ast.TypeNode {
    let result = type;

    while (this.check('[') && !this.peek().newlineBefore && this.peek(1).kind === ']') {
      this.next();
      this.next();
      result = { kind: 'ArrayType', element: result, ...this.span(start) };
    }

    return result;
  }

  /**
   * Grouping, `(string | number)[]`, or a function type written as an arrow,
   * `(paths string[]) => Shape`, the same as `func(string[]) Shape`. Its parameters may have
   * names, which only document them.
   */
  protected parseParenthesizedType(): ast.TypeNode {
    const start = this.next().start;
    const names: string[] = [];
    const params = this.groupParams(
      this.parseList(')', () => this.parseParamType(names)),
      names,
    );

    if (this.accept('=>')) {
      const result = this.parseType();
      const voids = result.kind === 'TypeReference' && result.name.name === 'void';

      return {
        kind: 'FuncType',
        params,
        results: voids ? [] : [result],
        ...iterator(names),
        ...this.span(start),
      };
    }

    if (params.length !== 1) {
      this.error(
        'types in parentheses are the parameters of a function type: (a A, b B) => R',
        start,
        this.span(start).end,
      );
    }

    return (
      params[0] ?? {
        kind: 'TypeReference',
        name: { kind: 'Identifier', name: 'any', start, end: start },
        typeArgs: [],
        start,
        end: start,
      }
    );
  }

  /** `{ name string; x, y number; area() number }`, separated by newlines, `;` or `,`. */
  protected override parseTypeMembers(): ast.TypeMember[] {
    this.expect('{');

    const members: ast.TypeMember[] = [];

    this.parseSeparated(
      () => this.check('}'),
      () => {
        members.push(...this.parseTypeMember());
        if (
          !this.accept(',') &&
          !this.accept(';') &&
          !this.check('}') &&
          !this.afterTypeArguments()
        ) {
          this.fail(`expected newline, ";" or "}" after member, found ${describe(this.peek())}`);
        }
      },
    );
    this.expect('}');

    return members;
  }

  protected parseTypeMember(): ast.TypeMember[] {
    const start = this.peek().start;

    // `[string]: Shape`: an object used as a map.
    if (this.accept('[')) {
      const key = this.parseType();

      if (key.kind !== 'TypeReference' || !['string', 'number'].includes(key.name.name)) {
        this.error(
          'the key of [key]: T is string or number, e.g. [string]: number',
          key.start,
          key.end,
        );
      }

      this.expect(']');
      this.expect(':', '":" and the type of the values, e.g. [string]: number');

      const type = this.parseType();

      return [{ kind: 'IndexSignature', key, type, ...this.span(start) }];
    }

    const name = this.parsePropertyName('member name');

    if (this.startsMethod()) {
      const params = this.parseParams(false, { rest: 'typed' });
      const results = this.parseResults(true);

      return [{ kind: 'MethodSignature', name, params, results, ...this.span(start) }];
    }

    // `x, y number` declares several properties of the same type.
    const names = [name];

    while (this.accept(',')) names.push(this.parsePropertyName('member name'));

    const type = this.parseType();

    return names.map((memberName): ast.PropertySignature => ({
      kind: 'PropertySignature',
      name: memberName,
      type,
      start: memberName.start,
      end: type.end,
    }));
  }
}

/** An outer replacement already includes its nested fixes. */
function replacedType(source: string, start: number, end: number, edits: TextEdit[]): string {
  let text = '';
  let offset = start;

  for (const edit of edits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (edit.start < offset) continue;
    text += source.slice(offset, edit.start) + edit.text;
    offset = edit.end;
  }

  return text + source.slice(offset, end);
}
