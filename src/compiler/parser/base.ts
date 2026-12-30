import type * as ast from '../ast.ts'
import type { Diagnostic, DiagnosticDetails } from '../diagnostics.ts'
import type { StringToken, Token, TokenKind } from '../lexer/token.ts'
import { STATEMENT_KEYWORDS, BRACKETS, type Context, ParseError, describe } from './syntax.ts'

// The parser is a chain of layers, one per area: base → simple statements → statements → control
// flow → ranges → jumps → params → declarations → decorators → classes → types → expressions → postfix →
// objects → literals → markup → Parser
// (parser.ts). Statements, expressions and markup contain each other, so methods of later layers
// that earlier ones call are declared here as abstract.
//
// This layer reads tokens, reports errors and recovers from them.

export abstract class ParserBase {
  // Implemented by later layers: the checking of statements, expressions and markup calls each other.

  protected abstract parseBreakOrContinue(): ast.BreakStatement | ast.ContinueStatement

  protected abstract parseLabeled(): ast.Statement

  protected abstract parseReturn(): ast.ReturnStatement

  protected abstract parseDefer(): ast.DeferStatement

  protected abstract parseFor(): ast.ForStatement | ast.ForInStatement
  /** `0..n` after `in` of a loop, or the expression itself. Implemented by RangeParser. */
  protected abstract parseRange(
    from: ast.Expression,
    key: ast.Identifier | null,
    go: boolean,
  ): ast.Expression

  protected abstract parseGoFor(): ast.ForStatement | ast.ForInStatement

  protected abstract parseIf(): ast.IfStatement

  protected abstract parseSwitch(): ast.SwitchStatement

  protected abstract parseSelect(): ast.SelectStatement

  protected abstract parseThrow(): ast.ThrowStatement

  /** `needs cart, auth` after the parameters of a decorator, or a component of the server. */
  protected abstract parseNeeds(): ast.Identifier[]

  protected abstract parseTry(): ast.TryStatement

  protected abstract parseComponent(
    start: number,
    exported: boolean,
    htmlTag?: ast.HtmlTag | null,
    decorators?: ast.DecoratorUse[],
  ): ast.ComponentDeclaration

  protected abstract parseDecorated(
    start: number,
    exported: boolean,
  ): ast.ComponentDeclaration | ast.FuncDeclaration

  protected abstract parseStore(start: number, exported: boolean): ast.StoreDeclaration

  protected abstract parseHook(start: number, exported: boolean): ast.HookDeclaration

  protected abstract isDecoratorDeclaration(): boolean

  protected abstract parseComptimeDecorator(
    start: number,
    exported: boolean,
  ): ast.DecoratorDeclaration
  protected abstract parseDecoratorDeclaration(
    start: number,
    exported: boolean,
  ): ast.DecoratorDeclaration

  protected abstract isDecoratorMember(): boolean

  protected abstract parseExport(): ast.Statement

  protected abstract parseFuncDeclaration(start: number, exported: boolean): ast.FuncDeclaration

  protected abstract parseImport(): ast.ImportDeclaration

  protected abstract parseClass(start: number, exported: boolean): ast.ClassDeclaration

  protected abstract parseAnonymousStruct(): ast.StructExpression

  protected abstract parseStruct(start: number, exported: boolean): ast.ClassDeclaration

  protected abstract parseInterface(start: number, exported: boolean): ast.InterfaceDeclaration

  protected abstract parseTypeAlias(start: number, exported: boolean): ast.TypeAliasDeclaration

  protected abstract parseFunctionBody(async?: boolean): ast.BlockStatement

  protected abstract canStartType(offset?: number): boolean

  protected abstract parseType(): ast.TypeNode

  protected abstract parseTypeArgs(): ast.TypeNode[]

  protected abstract parseTypeMembers(): ast.TypeMember[]

  protected abstract parseExpression(): ast.Expression

  protected abstract parsePostfix(expression: ast.Expression): ast.Expression

  protected abstract parsePrimary(): ast.Expression

  protected abstract isArrowFunctionAhead(): boolean

  protected abstract parseArguments(): (ast.Expression | ast.SpreadElement)[]

  protected abstract parseArrayLiteral(): ast.ArrayLiteral

  protected abstract parseConversion(): ast.ConversionExpression

  protected abstract parseMake(): ast.MakeExpression | null

  protected abstract parseStreamChan(start: number): ast.StreamChanExpression

  protected abstract parseQueue(): ast.QueueExpression | null

  protected abstract parseTopic(): ast.TopicExpression | null

  protected abstract parseDecode(): ast.DecodeExpression | null

  protected abstract parseArrowFunction(async?: boolean): ast.ArrowFunction

  protected abstract parseFuncExpression(async?: boolean): ast.FuncExpression

  protected abstract parseQuote(): ast.QuoteExpression
  protected abstract parseSplice(): ast.SpliceExpression
  protected abstract parseIdentifier(what?: string): ast.Identifier

  protected abstract parseList<T>(close: TokenKind, parseItem: () => T): T[]

  protected abstract parseNew(): ast.NewExpression

  protected abstract parseObjectLiteral(): ast.ObjectLiteral

  protected abstract parseParenthesized(): ast.Expression

  protected abstract parsePropertyName(what?: string): ast.Identifier

  protected abstract parseTemplate(first: StringToken): ast.TemplateLiteral

  protected abstract parseJsxElement(): ast.ElementExpression

  protected abstract parseStringLiteral(what?: string): ast.StringLiteral

  readonly diagnostics: Diagnostic[] = []

  protected readonly tokens: Token[]
  protected readonly source: string

  protected pos = 0

  protected context: Context = {
    topLevel: true,
    inFunction: false,
    inLoop: false,
    inBreakable: false,
    inDefer: false,
    inGoFor: false,
    // Modules are ES modules: `await` works at their top level.
    inAsync: true,
    wrapperAt: -1,
    noObjectLiteral: false,
    inComponent: false,
    inMarkup: false,
    labels: [],
  }

  /** Expressions written in parentheses, which the tree itself does not record. */
  protected readonly parenthesized = new WeakSet<ast.Expression>()

  /** Markup and components: the entries turn them off unless the package turns them on. */
  protected readonly markup: boolean

  /** Markup of the server, `"markup": "html"`: components and decorators may wait. */
  protected readonly server: boolean

  constructor(source: string, tokens: Token[], markup: boolean | 'html' = true) {
    this.source = source
    this.tokens = tokens
    this.markup = markup !== false
    this.server = markup === 'html'
  }

  /** Fails at markup, a component or a decorator when they are off, saying how to turn them on. */
  protected requireMarkup(what: string): void {
    if (this.markup) return
    this.fail(
      `${what} off: turn on markup and components with "rook": { "markup": true } in package.json, or with --markup`,
    )
  }

  protected peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!
  }

  protected check(kind: TokenKind): boolean {
    return this.peek().kind === kind
  }

  /**
   * The line ended with the `>` of type arguments, `votes Map<string, number>`: the lexer inserts
   * no semicolon after `>`, which may be an operator, so the line break ends the declaration here.
   */
  protected afterTypeArguments(): boolean {
    return this.pos > 0 && this.peek(-1).kind === '>' && this.peek().newlineBefore === true
  }

  /** Whether the current token is the word `word`, e.g. the contextual keyword `from`. */
  protected checkWord(word: string): boolean {
    const token = this.peek()

    return token.kind === 'Identifier' && token.text === word
  }

  protected next(): Token {
    const token = this.peek()

    if (token.kind !== 'EOF') this.pos++

    return token
  }

  protected accept(kind: TokenKind): boolean {
    if (!this.check(kind)) return false
    this.next()

    return true
  }

  protected acceptWord(word: string): boolean {
    if (!this.checkWord(word)) return false
    this.next()

    return true
  }

  protected expect(kind: TokenKind, what = `"${kind}"`): Token {
    if (this.check(kind)) return this.next()

    return this.fail(`expected ${what}, found ${describe(this.peek())}`)
  }

  /**
   * The `>` that closes type arguments or parameters. In `Box<Box<number>>` the lexer reads `>>`,
   * so a token that starts with `>` is split: its first character closes these.
   */
  protected expectTypeClose(what: string): void {
    const token = this.peek()

    if (token.kind === '>') {
      this.next()

      return
    }

    if (token.kind.startsWith('>')) {
      const rest = token.kind.slice(1) as typeof token.kind

      this.tokens[this.pos] = {
        ...token,
        kind: rest,
        text: token.text.slice(1),
        start: token.start + 1,
      } as Token

      return
    }

    this.fail(`expected ${what}, found ${describe(token)}`)
  }

  protected expectWord(word: string): void {
    if (!this.acceptWord(word)) this.fail(`expected "${word}", found ${describe(this.peek())}`)
  }

  protected isImplicitSemicolon(): boolean {
    const token = this.peek()

    return token.kind === ';' && token.text === ''
  }

  /** Start and end of a node that began at `start` and ends with the last consumed token. */
  protected span(start: number): ast.NodeBase {
    return { start, end: this.tokens[this.pos - 1]?.end ?? start }
  }

  /** Reports an error unless one was already reported at the same position. */
  protected error(message: string, start: number, end: number, details?: DiagnosticDetails): void {
    if (this.diagnostics.some((d) => d.start === start)) return
    this.diagnostics.push({ message, start, end, ...details })
  }

  /** Reports an error at the current token and abandons the current statement. */
  protected fail(message: string): never {
    const token = this.peek()

    return this.failAt(message, token.start, token.end)
  }

  protected failAt(
    message: string,
    start: number,
    end: number,
    details?: DiagnosticDetails,
  ): never {
    this.error(message, start, end, details)
    throw new ParseError(message)
  }

  /** Runs `parse` with some context flags changed. */
  protected withContext<T>(changes: Partial<Context>, parse: () => T): T {
    const saved = this.context

    this.context = { ...saved, ...changes }
    try {
      return parse()
    } finally {
      this.context = saved
    }
  }

  /** Inside brackets `{` starts an object literal again, even within an if/for/switch header. */
  protected nested<T>(parse: () => T): T {
    return this.withContext({ noObjectLiteral: false }, parse)
  }

  /**
   * Parses items separated by newlines or `;` until `isEnd`. A syntax error abandons only the item
   * it occurred in: the parser skips to the item's end and continues with the next one.
   */
  protected parseSeparated(isEnd: () => boolean, parseItem: () => void): void {
    while (!isEnd() && !this.check('EOF')) {
      if (this.accept(';')) continue

      const start = this.pos

      try {
        parseItem()
      } catch (error) {
        if (!(error instanceof ParseError)) throw error
        this.synchronize(start)
        if (this.pos === start) this.next()
      }
    }
  }

  /**
   * Skips the broken statement that began at token index `start`: up to the first `;` outside
   * brackets, or up to a `}` that closes the enclosing block.
   */
  protected synchronize(start: number): void {
    this.pos = start

    // The `;` inside a `for` header do not end the statement.
    const explicitSemicolonEnds = this.peek().kind !== 'for'
    const open: TokenKind[] = []

    while (true) {
      const token = this.next()
      const kind = token.kind

      if (kind === 'EOF') return
      if (kind === ';') {
        if (open.length === 0 && (token.text === '' || explicitSemicolonEnds)) return
        // A newline before a statement keyword: probably an unclosed bracket on the line above.
        if (token.text === '' && STATEMENT_KEYWORDS.has(this.peek().kind)) return
      } else if (kind === '(' || kind === '[' || kind === '{' || kind === 'TemplateHead') {
        open.push(kind)
      } else if (kind === 'TemplateMiddle') {
        // Closes one substitution and opens the next one.
      } else {
        const opening = BRACKETS[kind]

        if (opening !== undefined) {
          const index = open.lastIndexOf(opening)

          if (index !== -1) open.length = index
          else if (kind === '}') {
            // A `}` without a matching `{` closes the enclosing block: leave it to the block.
            this.pos--

            return
          }
        }
      }

      if (this.check('}') && !open.includes('{')) return
    }
  }
}
