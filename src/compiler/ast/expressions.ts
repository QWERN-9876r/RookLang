import type { ClassMember, NodeBase, Parameter } from './declarations.ts'
import type { ElementExpression, TypeNode } from './markup.ts'
import type { BlockStatement } from './statements.ts'

// ─── Expressions ─────────────────────────────────────────────────────────────────────────────────

export type Expression =
  | Identifier
  | NumberLiteral
  | BigIntLiteral
  | StringLiteral
  | RegExpLiteral
  | TemplateLiteral
  | BooleanLiteral
  | NullLiteral
  | ThisExpression
  | SuperExpression
  | ArrayLiteral
  | ObjectLiteral
  | QuoteExpression
  | SpliceExpression
  | ComptimeExpression
  | FuncExpression
  | ArrowFunction
  | UnaryExpression
  | BinaryExpression
  | ConditionalExpression
  | CallExpression
  | StructExpression
  | NewExpression
  | MemberExpression
  | IndexExpression
  | ElementExpression
  | DecoratorMember
  | AsExpression
  | GoExpression
  | ChanExpression
  | StreamChanExpression
  | QueueExpression
  | TopicExpression
  | DecodeExpression
  | TryExpression
  | ConversionExpression
  | MakeExpression
  | NonNullExpression
  | TaggedTemplateExpression
  | RangeExpression

/**
 * `0..n` after `in` of a `for`, the only place it is written: the numbers from `from` up to `to`,
 * without `to`. The end is computed once, before the loop.
 */
export interface RangeExpression extends NodeBase {
  kind: 'RangeExpression'
  from: Expression
  to: Expression
}

/** `user!`: the value is taken not to be null, as in TypeScript; nothing is checked at runtime. */
export interface NonNullExpression extends NodeBase {
  kind: 'NonNullExpression'
  expression: Expression
}

/** sql`select ... ${id}`: the function gets the strings and the values, as in JS. */
export interface TaggedTemplateExpression extends NodeBase {
  kind: 'TaggedTemplateExpression'
  tag: Expression
  quasi: TemplateLiteral
}

/**
 * `byte[]("rook")`: the UTF-8 bytes of a string. `string(data)`, the way back, is a call, since
 * `string` may be the name of a value.
 */
export interface ConversionExpression extends NodeBase {
  kind: 'ConversionExpression'
  type: TypeNode
  argument: Expression
}

/**
 * `make(File)`: the value of a type that the compiler computes, `{ name: "", size: 0 }`.
 * `make(float64[], n)` is a new typed array of `n` zeros; with `shared`, `make(float64[], n,
 * shared)`, on a SharedArrayBuffer, which the workers of `go for` write into without copies.
 */
export interface MakeExpression extends NodeBase {
  kind: 'MakeExpression'
  type: TypeNode
  /** The length of a typed array; null for the value of the type itself. */
  length: Expression | null
  shared: boolean
}

/** `chan<number>(10)`: a new channel with room for 10 values; `chan<number>()` has none. */
export interface ChanExpression extends NodeBase {
  kind: 'ChanExpression'
  element: TypeNode
  size: Expression | null
}

/** `queue<number>()`: a new, empty queue; `queue<number>([1, 2])` starts with these values. */
export interface QueueExpression extends NodeBase {
  kind: 'QueueExpression'
  element: TypeNode
  items: Expression | null
}

/** `topic<CartEvent>("cart")`: values of the tabs of a site, over a BroadcastChannel of that name. */
export interface TopicExpression extends NodeBase {
  kind: 'TopicExpression'
  element: TypeNode
  name: Expression
}

/**
 * `decode<User>(body)`: JSON text, or a value from JS, checked against a type when the program
 * runs; it gives `(User, error)`.
 */
export interface DecodeExpression extends NodeBase {
  kind: 'DecodeExpression'
  type: TypeNode
  argument: Expression
}

/**
 * `try JSON.parse(text)`: an exception in the expression, or a rejected Promise that an `await` in
 * it waits for, becomes the error of `(T, error)`.
 */
export interface TryExpression extends NodeBase {
  kind: 'TryExpression'
  argument: Expression
}

/**
 * `chan(res.body, 4)`: a channel that receives the chunks of a ReadableStream, with room for 4,
 * and a channel that gets the error of the stream, or null at its end.
 */
export interface StreamChanExpression extends NodeBase {
  kind: 'StreamChanExpression'
  stream: Expression
  size: Expression | null
}

/**
 * `go work(x)`: calls a function of the module in a worker, with copies of the arguments. As an
 * expression it is a Promise of what the function returns; as a statement nothing waits for it.
 */
export interface GoExpression extends NodeBase {
  kind: 'GoExpression'
  call: CallExpression
}

/**
 * `value as Type`: the value seen as another type, as in TypeScript. The types must be related:
 * one assignable to the other. Nothing is left of it in JS.
 */
export interface AsExpression extends NodeBase {
  kind: 'AsExpression'
  expression: Expression
  type: TypeNode
}

export interface Identifier extends NodeBase {
  kind: 'Identifier'
  name: string
}

export interface NumberLiteral extends NodeBase {
  kind: 'NumberLiteral'
  value: number
  /** Source text, e.g. `0xff` or `1_000`, so code generation can keep it as written. */
  raw: string
}

/** `10n`: a bigint. Its value is in `raw` only, so that the tree stays plain data for JSON. */
export interface BigIntLiteral extends NodeBase {
  kind: 'BigIntLiteral'
  /** Source text with the `n`, e.g. `0xffn` or `1_000n`; JS writes it the same way. */
  raw: string
}

export interface StringLiteral extends NodeBase {
  kind: 'StringLiteral'
  /** Contents with escapes resolved. */
  value: string
  /** Source text including quotes. */
  raw: string
}

/** `/ab+c/gi`, which JS writes the same way. */
export interface RegExpLiteral extends NodeBase {
  kind: 'RegExpLiteral'
  /** As it is written, between the slashes. */
  pattern: string
  flags: string
}

/** `` `Hello, ${name}!` ``: `quasis` always has one element more than `expressions`. */
export interface TemplateLiteral extends NodeBase {
  kind: 'TemplateLiteral'
  quasis: TemplateElement[]
  expressions: Expression[]
}

/** A text part of a template literal, without the backticks and `${` / `}` around it. */
export interface TemplateElement extends NodeBase {
  kind: 'TemplateElement'
  /** Contents with escapes resolved. */
  value: string
  /** Contents as written in the source. */
  raw: string
}

export interface BooleanLiteral extends NodeBase {
  kind: 'BooleanLiteral'
  value: boolean
}

export interface NullLiteral extends NodeBase {
  kind: 'NullLiteral'
}

export interface ThisExpression extends NodeBase {
  kind: 'ThisExpression'
}

/** `super` in `super(name)` and `super.greet()`. */
export interface SuperExpression extends NodeBase {
  kind: 'SuperExpression'
}

/** `[1, 2, ...rest]` */
export interface ArrayLiteral extends NodeBase {
  kind: 'ArrayLiteral'
  elements: (Expression | SpreadElement)[]
}

/** `{ name: "Ann", age, ...defaults }` */
export interface ObjectLiteral extends NodeBase {
  kind: 'ObjectLiteral'
  properties: (Property | SpreadElement)[]
}

/** `name: value`, `"content-type": value`, or shorthand `name` (then `value` is an Identifier). */
export interface Property extends NodeBase {
  kind: 'Property'
  key: Identifier | StringLiteral
  value: Expression
  shorthand: boolean
  /** `fetch(req Request) Response { ... }`: a method, whose value is a FuncExpression. */
  method?: true
}

/** `...xs` in array literals, object literals and call arguments. */
export interface SpreadElement extends NodeBase {
  kind: 'SpreadElement'
  argument: Expression
}

export interface QuoteExpression extends NodeBase {
  kind: 'QuoteExpression'
  expression: Expression | BlockStatement
}

export interface SpliceExpression extends NodeBase {
  kind: 'SpliceExpression'
  expression: Expression
}

/** A value calculated during compilation. */
export interface ComptimeExpression extends NodeBase {
  kind: 'ComptimeExpression'
  body: BlockStatement
}

/** `func(x number) number { return x * x }` */
export interface FuncExpression extends NodeBase {
  kind: 'FuncExpression'
  /** `async func(...)`: its results are those of the Promise it returns. */
  async?: true
  params: Parameter[]
  results: TypeNode[]
  body: BlockStatement
}

/** `x => x * 2`, `(a, b number) => a + b`, `() => { ... }`. The result type is inferred. */
export interface ArrowFunction extends NodeBase {
  kind: 'ArrowFunction'
  /** `async x => ...`. */
  async?: true
  params: Parameter[]
  body: BlockStatement | Expression
}

/**
 * `await` and `<-ch`, the receive from a channel, are allowed only in async functions and at the
 * top level of a module.
 */
export type UnaryOperator = '!' | '-' | '+' | '~' | 'typeof' | 'await' | '<-' | '++' | '--'

export interface UnaryExpression extends NodeBase {
  kind: 'UnaryExpression'
  operator: UnaryOperator
  argument: Expression
}

export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '**'
  | '=='
  | '!='
  | '<'
  | '>'
  | '<='
  | '>='
  | '&&'
  | '||'
  | '??'
  | '&'
  | '|'
  | '^'
  | '<<'
  | '>>'
  | '>>>'
  | 'instanceof'

export interface BinaryExpression extends NodeBase {
  kind: 'BinaryExpression'
  operator: BinaryOperator
  left: Expression
  right: Expression
}

/** `cond ? a : b` */
export interface ConditionalExpression extends NodeBase {
  kind: 'ConditionalExpression'
  test: Expression
  consequent: Expression
  alternate: Expression
}

/** `f(x)`, or `f?.(x)` when `optional`. */
export interface CallExpression extends NodeBase {
  kind: 'CallExpression'
  callee: Expression
  /** `create<number>()`: type arguments given, not inferred. */
  typeArgs?: TypeNode[]
  arguments: (Expression | SpreadElement)[]
  optional: boolean
}

/** An anonymous structure with its own fields and instance methods. */
export interface StructExpression extends NodeBase {
  kind: 'StructExpression'
  members: ClassMember[]
}

/** `new User("Ann", 30)` */
export interface NewExpression extends NodeBase {
  kind: 'NewExpression'
  /** `Shape{width: 10}` calls the structure's initializer. */
  struct?: true
  callee: Expression
  arguments: (Expression | SpreadElement)[]
}

/** `a.b`, or `a?.b` when `optional`. The property may be a keyword, e.g. `xs.map`. */
export interface MemberExpression extends NodeBase {
  kind: 'MemberExpression'
  object: Expression
  property: Identifier
  optional: boolean
}

/** `a[i]`, or `a?.[i]` when `optional`. */
export interface IndexExpression extends NodeBase {
  kind: 'IndexExpression'
  object: Expression
  index: Expression
  optional: boolean
}

/**
 * `@visible.shown` or `@visible.show()`: a public member of a decorator applied to the component,
 * read or called. The names belong to the decorator, not to any scope, so walkers do not visit them
 * as identifiers.
 */
export interface DecoratorMember extends NodeBase {
  kind: 'DecoratorMember'
  decorator: Identifier
  member: Identifier
}
