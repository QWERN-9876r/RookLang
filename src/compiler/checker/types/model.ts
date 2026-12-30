import type { Visibility } from '../../ast.ts'

// The types the checker works with, after names and aliases are resolved.

/** Types as the checker sees them, after names and aliases have been resolved. */
export type Type =
  | CodeType
  | SimpleType
  | ArrayType
  | NullableType
  | FunctionType
  | ComponentType
  | ObjectType
  | ClassType
  | ClassValueType
  | TupleType
  | TypeParam
  | UnionType
  | LiteralType

export interface CodeType {
  kind: 'code'
  type: Type
}

export interface SimpleType {
  integer?: 'int' | 'int32'
  kind:
    | 'number'
    | 'bigint'
    | 'string'
    | 'bool'
    | 'any'
    | 'void'
    | 'null'
    | 'never'
    | 'unknown'
    | 'opaque'
}

export const NUMBER: SimpleType = { kind: 'number' }
export const INT: SimpleType = { kind: 'number', integer: 'int' }
export const INT32: SimpleType = { kind: 'number', integer: 'int32' }
/** Whole numbers of any size, `10n`; they do not mix with numbers. */
export const BIGINT: SimpleType = { kind: 'bigint' }
export const STRING: SimpleType = { kind: 'string' }
export const BOOL: SimpleType = { kind: 'bool' }
/** Values from JS: anything goes, nothing is checked. */
export const ANY: SimpleType = { kind: 'any' }
/** A value whose type must be checked before it is used. */
export const OPAQUE: SimpleType = { kind: 'opaque' }
/** What a call to a function without results gives. */
export const VOID: SimpleType = { kind: 'void' }
/** The type of the `null` literal. */
export const NULL: SimpleType = { kind: 'null' }
/** Element type of an empty array literal: assignable to every type. */
export const NEVER: SimpleType = { kind: 'never' }
/** The type of an expression that already has an error: accepted everywhere to avoid follow-up errors. */
export const UNKNOWN: SimpleType = { kind: 'unknown' }

export interface ArrayType {
  kind: 'array'
  element: Type
  /**
   * The types by position of a tuple of a `.d.ts`, `[K, V]`, or of an array literal: only for
   * inferring type parameters, since the array may change. `element` is the union of them.
   */
  positions?: Type[]
}

/** `?T`; the inner type itself is never nullable. */
export interface NullableType {
  kind: 'nullable'
  type: Type
}

export interface FunctionType {
  kind: 'function'
  comptime?: true | undefined
  params: Type[]
  /** How many parameters must be passed; the others may be left out (builtins only). */
  required: number
  /** Element type of a trailing `...rest` parameter (builtins only). */
  rest: Type | null
  results: Type[]
  /** Type parameters inferred from the arguments of each call, e.g. `map` or `func first<T any>`. */
  typeParams: TypeParam[]
  /** The other signatures of an overloaded function from a `.d.ts`; a call uses the first that fits. */
  overloads?: FunctionType[]
  /** Event name in argument 1 selects the type received by the listener in argument 2. */
  eventTypes?: ReadonlyMap<string, Type>
  /** Type parameters whose resolved values appear in the results, as in Promise.all. */
  awaitedParams?: TypeParam[]
  /**
   * `func(yield func(T) bool)`, a function with a `yield` parameter: an iterator. It
   * compiles to a JS generator, and `for v in f` goes over what it yields.
   */
  iterator?: boolean
  /**
   * `make(T)` and `decode<T>(x)` in a generic function that other modules call: the values of its
   * type parameters that it takes before its own parameters (checker/type-values.ts).
   */
  typeValues?: readonly TypeValue[]
}

/** A value that a type parameter gives a generic function: a function that makes one, or the type. */
export interface TypeValue {
  param: TypeParam
  kind: 'make' | 'decode'
}

/**
 * `comp(title string, kind ?Kind)`: a component as a value, which a tag uses,
 * `<section.content />`. A tag passes the properties in this order.
 */
export interface ComponentType {
  kind: 'component'
  params: ComponentParam[]
  /** On the server, what the component gives (docs/server.md). */
  result?: Type
}

export interface ComponentParam {
  name: string
  type: Type
  /** May be left out: the type is nullable, the property has a default value, or is `children`. */
  optional: boolean
}

export interface Member {
  type: Type
  method: boolean
  visibility: Visibility
  /** The class that declares the member, for visibility checks. */
  owner: ClassInfo | null
  /** `readonly id string`: only its value and the constructor of its class assign it. */
  readonly?: true
  /**
   * A getter, a setter or both, as in `get area() number`: the member is a value of its type, which
   * a getter alone cannot be assigned and a setter alone cannot be read.
   */
  accessor?: 'get' | 'set' | 'both'
  /** `abstract area() number`: a subclass that is not abstract implements it. */
  abstract?: true
}

/** Interfaces, object type literals and the types of object literals. */
export interface ObjectType {
  kind: 'object'
  name: string | null
  store?: object
  members: Map<string, Member>
  /** For callable builtins like `Number(x)`. */
  call: FunctionType | null
  /** `new` on a value of this type, as with `declare var Foo: { new(): Foo }` in a `.d.ts`. */
  construct?: FunctionType
  /** `[key: string]: T` in a `.d.ts`: the type of members that are not listed. */
  index?: Type
  /** `[index: number]: T` in a `.d.ts`: what `x[i]` gives, as with typed arrays. */
  numberIndex?: Type
  /** `[Keys]: T`, where `Keys` is a finite union of string literals; each key may be absent. */
  finiteIndex?: { key: Type; type: Type; keys: readonly string[] }
  /** What `for v in x` gives: the values of `[Symbol.iterator]()` in a `.d.ts`. */
  iterates?: Type
  /** What `for v in x` waits for: the values of `[Symbol.asyncIterator]()`, as of a Node stream. */
  asyncIterates?: Type
  /** A generic interface, `interface Box<T>`: its members use these parameters. */
  typeParams?: TypeParam[]
  /** `Box<number>`: the generic interface and the type arguments it was made from. */
  instanceOf?: { template: ObjectType; args: Type[] }
  /** See ClassType. */
  alias?: string
}

export interface ClassInfo {
  /** Stable identity of an external TypeScript class across separate compiler programs. */
  declarationKey?: string
  name: string
  superClass: ClassInfo | null
  /** Extends a JS class whose members are unknown. */
  untypedBase: boolean
  /** Own instance members; inherited ones are found through `superClass`. */
  members: Map<string, Member>
  statics: Map<string, Member>
  /** Own constructor; `null` means it is inherited (or empty). */
  ctor: FunctionType | null
  /** `class Stack<T>`: members use these parameters, instances give them arguments. */
  typeParams: TypeParam[]
  /** Type arguments for a generic base class: the defaults of a class from a `.d.ts`. */
  superArgs?: Type[]
  ctorVisibility: Visibility
  struct?: true
  anonymousStruct?: true
  structFields?: ObjectType
  structDefaults?: Set<string>
  /** `abstract class Shape`: `new` makes only instances of its subclasses. */
  abstract?: boolean
  /**
   * `data class Point`: its fields are data, and its instances go to other threads with their
   * class. False for the other classes of Rook; not set for those of a `.d.ts`.
   */
  data?: boolean
  /** What `for v in x` waits for: the values of `[Symbol.asyncIterator]()` in a `.d.ts`. */
  asyncIterates?: Type
  instance: ClassType
  value: ClassValueType
}

/** An instance of a class; `args` are the type arguments of a generic class: `Stack<number>`. */
export interface ClassType {
  kind: 'class'
  info: ClassInfo
  args?: Type[]
  /**
   * The `type` alias of an instance, `NumberBox` of `type NumberBox Box<number>`: a `.d.ts` names
   * it so, since a module that imports NumberBox does not import Box.
   */
  alias?: string
}

/** The class itself: its constructor and static members. */
export interface ClassValueType {
  kind: 'classValue'
  info: ClassInfo
}

/** Several results of a call; only allowed where they are unpacked into variables. */
export interface TupleType {
  kind: 'tuple'
  types: Type[]
}

export interface TypeParam {
  kind: 'param'
  name: string
  /** `T Shape`: what the argument must be, and what a value of type `T` can do. */
  constraint?: Type | null
  /** Used when no argument is given: `T = string` in a `.d.ts`. */
  default?: Type
}

/**
 * `string | number`: at least two members, none of them nullable, a union or `any` (see `union`).
 * A union that may also be null is wrapped in `NullableType`: `?(string | number)`.
 */
export interface UnionType {
  kind: 'union'
  types: Type[]
  /** The `type` alias it was declared with, for messages: `Filter`. */
  name?: string
}

/** `"all"`, `42`, `true`: a type with a single value. */
export interface LiteralType {
  kind: 'literal'
  value: string | number | boolean
}
