import type * as ast from '../ast.ts'
import type { GoroutineFacts } from '../analysis/goroutines.ts'
import type { Wrapper } from '../analysis/decorators.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type { TextEdit } from '../diagnostics.ts'
import type { InlinePackage } from '../analysis/inline-packages.ts'
import type { SymbolAt, SymbolReference } from './navigation.ts'
import type { Root } from '../markup/refs.ts'
import type { TypeValues } from './type-values.ts'
import { GLOBAL_TYPES, GLOBAL_VALUES, LIBRARY_TYPES, ROOK_VALUES } from './builtins.ts'
import { type ClassInfo, type FunctionType, type Type, type TypeParam } from './types.ts'

// What the layers of the checker share: the options and results of `check`, scopes and bindings,
// and the context of the function and the class being checked.

export interface CompilerDecorator {
  node: ast.DecoratorDeclaration
  program: ast.Program
  references: readonly SymbolReference[]
  signature: FunctionType
  errors: readonly Diagnostic[]
  types: WeakMap<ast.Expression, Type>
}

export interface ModuleExports {
  comptimeDecorators?: Map<string, CompilerDecorator>
  values: Map<string, Type>
  types: Map<string, Type>
  /** `export dec`: decorators have a namespace of their own. */
  decorators?: Map<string, DecoratorInfo>
  /** `export comp`: components are used as tags, not as values. */
  components?: Map<string, ComponentInfo>
  /** `export state`: other modules read it, and change it only with the functions of its module. */
  shared?: Set<string>
}

/** What `importModule` found: the module's exports, an error for the import, or nothing (untyped). */
export type ImportResult = { exports: ModuleExports; path?: string } | { error: string } | undefined

/**
 * Types of the JS standard library and the DOM from TypeScript's lib files and global `@types`.
 * Read from declarations in Node and generated ahead of time for the browser compiler.
 */
export interface Library {
  /** A global value, e.g. `document`. */
  value(name: string): Type | undefined
  /** A global type, e.g. `HTMLElement`. */
  type(name: string): Type | undefined
  /** The TypeScript interface of a primitive: `String`, `Number`, `BigInt` or `Boolean`. */
  primitive(kind: 'string' | 'number' | 'bigint' | 'bool'): Type | undefined
  /** The TypeScript interface `Array<element>`. */
  array(element: Type): Type | undefined
  /** What `<tag>` creates: `HTMLElementTagNameMap[tag]`, or `SVGElementTagNameMap[tag]` in SVG. */
  element(tag: string, svg?: boolean): Type | undefined
  /** The event of `on<name>`: `HTMLElementEventMap[name]`, e.g. `MouseEvent` for `click`. */
  event(name: string): Type | undefined
  /** For completion in editors: the names of the global values, the global types or the tags. */
  names?(of: 'value' | 'type' | 'tag'): Iterable<string>
}

export interface CheckOptions {
  registeringMarkup?: boolean
  extensionArguments?: Map<ast.DecoratorUse, FunctionType>
  strictSharedAccess?: boolean
  /** Called for imports of `.rk` modules; without it, every import is untyped (`any`). */
  importModule?: (specifier: string) => ImportResult
  /**
   * Called for the other imports (packages, `node:` modules, `.ts` files): their types come from
   * TypeScript declarations. Without it, or for a module without types, the import is untyped.
   */
  importDeclarations?: (specifier: string) => ImportResult
  /** Types of the standard library and the DOM. */
  library?: Library
  /** Markup of the server, `"markup": "html"`: strings of HTML and components that wait. */
  server?: boolean
  /**
   * For completion in editors: the name written where the cursor is. The result then lists what
   * can be written there (see completion.ts).
   */
  completion?: string
  /** Offset for an editor's hover and definition request. */
  navigationAt?: number
  navigationAll?: boolean
}

export interface CheckResult {
  expandedProgram?: ast.Program
  extensionHelpers?: Set<ast.FuncDeclaration>
  diagnostics: Diagnostic[]
  /** Problems that do not stop compilation, e.g. a CSS selector that matches nothing. */
  warnings: Diagnostic[]
  exports: ModuleExports
  /** Types of every declaration at the top level of the module, exported or not. */
  declarations: ModuleExports
  /** Types of checked expressions, for code generation (e.g. how to insert element children). */
  types: WeakMap<ast.Expression, Type>
  /** What make(T) and decode<T> of generic functions are in the code (type-values.ts). */
  typeValues: TypeValues
  goroutineFacts: GoroutineFacts
  /** The data classes that the module declares or imports, by their names here. */
  dataClasses: Set<string>
  /** With the `completion` option: what can be written at the cursor, if the check reached it. */
  completion?: CompletionResult
  symbol?: SymbolAt
  references?: readonly SymbolReference[]
}

/** Where the cursor is in the source. */
export type CompletionContext =
  'value' | 'member' | 'type' | 'tag' | 'attribute' | 'decorator' | 'literal'

export interface CompletionResult {
  context: CompletionContext
  items: Completion[]
}

export interface Completion {
  name: string
  kind:
    | 'variable'
    | 'constant'
    | 'function'
    | 'class'
    | 'component'
    | 'type'
    | 'property'
    | 'method'
    | 'keyword'
    | 'tag'
    | 'attribute'
    | 'literal'
  /** The type, as Rook writes it. */
  detail?: string
  /** If the completion inserts text other than its label (for example, a quoted string). */
  insertText?: string
  /** A name exported by another module of the package: choosing it imports it (auto-import.ts). */
  import?: { specifier: string; edit: TextEdit }
}

export type { TextEdit } from '../diagnostics.ts'

export type BindingKind =
  | 'let'
  | 'const'
  | 'state'
  | 'derived'
  | 'ref'
  | 'param'
  | 'prop'
  | 'function'
  | 'class'
  | 'import'
  | 'loop'
  | 'catch'
  | 'builtin'
  | 'component'

export interface Binding {
  name: string
  kind: BindingKind
  /** `null` while a variable is declared but its declaration has not been checked yet. */
  type: Type | null
  /** For components, which exist only at compile time and are used as tags. */
  component?: ComponentInfo
  failedImport?: boolean
  importSource?: ast.StringLiteral
  /** State of another module, `state items` there, which is read-only here: its module's path. */
  shared?: string
  /**
   * `const user, err = loadUser(id)` of `(User, error)`: the error has the values that are not null
   * once it is null, and each of them has the error (error-results.ts).
   */
  guards?: Binding[]
  guardedBy?: Binding
  /**
   * A constant of the module with a written type or a literal value: its type, known before its
   * declaration is checked. The fields of classes, which are resolved first, may use it.
   */
  early?: Type
  /** The list that `for item in items` goes over, which `bind:item={item}` writes into. */
  iterable?: ast.Expression
}

export interface ComponentInfo {
  node: ast.ComponentDeclaration
  /** Properties by name; optional ones have a default value or a nullable type. */
  props: Map<string, { type: Type; optional: boolean; bind?: true }>
  /** Names from the module that the component's code uses, computed when first needed. */
  freeNames: Set<string> | null
  /**
   * Compiled to a function, not inlined: it uses itself, directly or through other components, it
   * is a web component (`@html-tag`), or other modules use it (`export comp`).
   */
  isFunction: boolean
  /** The decorators applied to it that exist, in the order they are written. */
  decorators: DecoratorInfo[]
  /** The component with its decorators applied: the code that is inlined where it is used. */
  expanded: ast.ComponentDeclaration
  /**
   * The type of `<Card />` for an exported component, found in its module: the tags of its markup
   * are names there.
   */
  result: Type | null
  /**
   * The element at the top of what `<Card />` creates, which `<Card ref={card} />` creates in
   * advance, or why it is not known; found in its module once its body is checked.
   */
  root: Root | null
  /**
   * For an exported component: what another module needs to inline it instead of calling it, and
   * the types of the expressions of this module, for the code generator there.
   */
  inline: InlinePackage | null
  expressionTypes: WeakMap<ast.Expression, Type> | null
}

export interface DecoratorInfo {
  node: ast.DecoratorDeclaration
  /** The types of the parameters, resolved with the other declarations of the module. */
  params: Type[]
  /** Public state, constants and functions, known once the body is checked. */
  members: Map<string, PublicMember>
  /** The declarations of the body and the parameters: a member that is not public is one of them. */
  names: Set<string>
  /** Names from the module that the decorator's code uses, computed when first needed. */
  freeNames: Set<string> | null
  /** On the server, what the early returns of the body give instead of the component: guards. */
  guards?: Type[]
  /** `return (content Element) => ...`, with the type of what it gets from the component. */
  wrapper: { node: Wrapper; param: Type; result: Type | null } | null
  /** The decorators after `needs` that exist; they are applied above it. */
  needed: DecoratorInfo[]
  /** The decorators after `includes` that exist: applied with it, above its own body. */
  included: DecoratorInfo[]
  /**
   * For an exported decorator: the names of its module that its code uses, which other modules get
   * through hidden exports, and the types of its expressions, for the code generator there.
   */
  moduleNames: string[]
  expressionTypes: WeakMap<ast.Expression, Type> | null
  /** For an exported decorator: the components of its module that its code uses. */
  inline: InlinePackage | null
}

export interface PublicMember {
  kind: 'state' | 'derived' | 'const' | 'ref' | 'func'
  type: Type
}

/**
 * The decorators applied with those they include, which come before them: `@shop` of
 * `dec shop() includes visible, cart` gives visible, cart, shop. A cycle of includes is reported
 * where the decorators are declared; here it stops.
 */
export function withIncluded(
  decorators: readonly DecoratorInfo[],
  seen: ReadonlySet<DecoratorInfo> = new Set(),
): DecoratorInfo[] {
  return decorators.flatMap((each) =>
    seen.has(each) ? [] : [...withIncluded(each.included, new Set([...seen, each])), each],
  )
}

/** A `type` alias, resolved when first used. */
export interface AliasEntry {
  kind: 'alias'
  node: ast.TypeAliasDeclaration
  scope: Scope
  /** `type Pair<A, B any> ...`: references give arguments for these. */
  params: TypeParam[]
  resolved: Type | null
  resolving: boolean
}

export class Scope {
  readonly parent: Scope | null
  readonly values = new Map<string, Binding>()
  readonly types = new Map<string, Type | AliasEntry>()

  constructor(parent: Scope | null) {
    this.parent = parent
  }
}

export interface FunctionContext {
  /** Declared result types, or `null` when they are inferred from the `return` statements. */
  results: Type[] | null
  /** Types of the `return` statements, for inferring the results. */
  returns: Type[][]
  isConstructor: boolean
  /** The body of a component: every `return` gives markup. */
  isComponent?: boolean
  /** An async function, which may wait: `await`, `<-ch`, `for v in ch`. */
  isAsync?: boolean
  /**
   * The function may end without a value, as in TypeScript: its result is `any`, or it is a
   * callback whose result in a `.d.ts` is `void | T`, `onopen = () => { ... }`.
   */
  mayEnd?: boolean
}

export interface ClassContext {
  info: ClassInfo
  isStatic: boolean
}

/**
 * A variable, or a path of data fields from it that is narrowed like one: `order.delivery` is the
 * binding of `order` with the path `"delivery"`. The path of the variable itself is empty.
 */
export interface Place {
  binding: Binding
  path: string
}

const places = new WeakMap<Binding, Map<string, Place>>()

/** The same object for the same variable and path, so that it is a key of a `Flow`. */
export function placeOf(binding: Binding, path = ''): Place {
  let byPath = places.get(binding)

  if (!byPath) {
    byPath = new Map()
    places.set(binding, byPath)
  }

  let place = byPath.get(path)

  if (!place) {
    place = { binding, path }
    byPath.set(path, place)
  }

  return place
}

/**
 * Types of variables and paths narrowed by the code before the current point, e.g. `?User` →
 * `User` after `if user == null { return }`.
 */
export type Flow = Map<Place, Type>
export type Narrowing = [Place, Type][]

export const NARROWABLE: ReadonlySet<BindingKind> = new Set([
  'let',
  'const',
  'state',
  'derived',
  'param',
  'prop',
  'catch',
  'loop',
  'ref',
])

/** With a library, JS globals are looked up there when used. */
export function globalScope(library: Library | undefined): Scope {
  const scope = new Scope(null)

  for (const [name, type] of library ? ROOK_VALUES : GLOBAL_VALUES) {
    scope.values.set(name, { name, kind: 'builtin', type })
  }

  for (const [name, type] of GLOBAL_TYPES) {
    if (library && LIBRARY_TYPES.has(name)) continue
    scope.types.set(name, type)
  }

  return scope
}
