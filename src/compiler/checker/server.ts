import type { ModuleExports } from './context.ts'
import { promiseOf } from './promise.ts'
import {
  ANY,
  OPAQUE,
  createClass,
  func,
  instantiate,
  nullable,
  NUMBER,
  property,
  STRING,
  union,
  VOID,
  type ComponentType,
  type FunctionType,
  type ObjectType,
  type Type,
  type TypeParam,
} from './types.ts'

// The types of the server ("rook": { "markup": "html" }, docs/server.md): Html, what markup gives
// there, and the exports of "rooklang/server", which the checker knows itself, so that the
// browser compiler, without TypeScript declarations, types them too.

export { SERVER_MODULE } from '../runtime-module.ts'

/**
 * A string of HTML: a class of its own, so that a string is not taken for one. Its text is
 * private, as in $$safeHtml of the runtime, which makes the class nominal: no other object is an Html.
 */
const HTML_CLASS = createClass('Html')

HTML_CLASS.members.set('text', { ...property(STRING, HTML_CLASS), visibility: 'private' })

export const HTML = HTML_CLASS.instance

/** `Content<T>`: the children of a component, which it renders by calling them. */
const CONTENT_TEMPLATE: ObjectType = {
  kind: 'object',
  name: 'Content',
  members: new Map(),
  call: null,
  typeParams: [{ kind: 'param', name: 'T', constraint: null }],
}

/**
 * The children of a component on the server: a function that renders them and gives what they
 * give, `T`, which is Html for markup. `Content` alone is `Content<Html>`.
 */
export function contentOf(result: Type): ObjectType {
  return {
    kind: 'object',
    name: 'Content',
    members: new Map(),
    call: func([], [result]),
    instanceOf: { template: CONTENT_TEMPLATE, args: [result] },
  }
}

/** What the children give, if the type is `Content<T>` of the server. */
export function contentResult(type: Type): Type | null {
  return type.kind === 'object' && type.instanceOf?.template === CONTENT_TEMPLATE
    ? type.instanceOf.args[0]!
    : null
}

/** `{ "Cache-Control": "no-store" }`: names of headers and their values. */
const HEADERS: ObjectType = {
  kind: 'object',
  name: null,
  members: new Map(),
  call: null,
  index: STRING,
}

/** `{ status: 404, headers: { ... } }` of `reply`. */
const REPLY_INIT: ObjectType = {
  kind: 'object',
  name: 'ReplyInit',
  members: new Map([
    ['status', property(nullable(NUMBER))],
    ['headers', property(nullable(HEADERS))],
  ]),
  call: null,
}

/** `{ port: 8080, hostname: "0.0.0.0", props: { ... } }` of `serve`. */
const SERVE_OPTIONS: ObjectType = {
  kind: 'object',
  name: 'ServeOptions',
  members: new Map([
    ['port', property(nullable(NUMBER))],
    ['hostname', property(nullable(STRING))],
  ]),
  call: null,
}

/** The result of the page of a route, T of `Route<T>`; Html when it is not written. */
const PAGE: TypeParam = { kind: 'param', name: 'T', constraint: null, default: HTML }

/**
 * `Route<T>` of `route("/users/:id", UserPage)`: its path, and `match`, which gives the page with
 * the parameters of the path as its properties, `comp() T`, or null for another path.
 */
const ROUTE_TEMPLATE: ObjectType = {
  kind: 'object',
  name: 'Route',
  members: new Map([
    ['path', property(STRING)],
    [
      'match',
      property(func([STRING], [nullable({ kind: 'component', params: [], result: PAGE })])),
    ],
  ]),
  call: null,
  typeParams: [PAGE],
}

/** `Route<T>` of a page that gives T. */
export function routeOf(result: Type): ObjectType {
  return instantiate(ROUTE_TEMPLATE, [result])
}

/**
 * `route(path, page)`. The page is any component here: the checker checks the call itself
 * (src/compiler/checker/routes.ts), the parameters of the path against the properties of the page.
 */
export const ROUTE_FUNCTION = func([STRING, ANY], [routeOf(HTML)])

/**
 * The types of the library that "rooklang/server" uses, any where they are not known (the
 * playground has no lib files and no @types/node).
 */
export interface ServerLibrary {
  request: Type
  response: Type
  promise: Type | undefined
  /** IncomingMessage and Server of node:http. */
  incoming: Type
  server: Type
}

/** The signatures whose second argument depends on the root component. */
export const serverEntries = new WeakMap<
  FunctionType,
  {
    kind: 'handler' | 'serve'
    library: ServerLibrary
  }
>()

export function rootEntry(
  kind: 'handler' | 'serve',
  library: ServerLibrary,
  root?: ComponentType,
): FunctionType {
  const { request, response, promise } = library
  const A: TypeParam = { kind: 'param', name: 'A', default: VOID }
  const B: TypeParam = { kind: 'param', name: 'B', default: VOID }
  const props = root?.params.filter(({ name }) => name !== 'request') ?? []
  const shape: ObjectType = {
    kind: 'object',
    name: null,
    members: new Map(
      props.map(({ name, type, optional }) => [name, property(optional ? nullable(type) : type)]),
    ),
    call: null,
  }
  const given = union([shape, promiseOf(promise, [shape])])
  const required = props.some((prop) => !prop.optional)
  const rootType = root ?? OPAQUE

  if (kind === 'handler') {
    const callback = func([request, A, B], [given])
    const input = union([shape, callback])
    const answer = promiseOf(promise, [response])

    return func([rootType, required ? input : nullable(input)], [func([request, A, B], [answer])], {
      required: required ? 2 : 1,
      typeParams: [A, B],
    })
  }

  const input = union([shape, func([request, library.incoming], [given])])
  const options: ObjectType = {
    ...SERVE_OPTIONS,
    members: new Map([
      ...SERVE_OPTIONS.members,
      ['props', property(required ? input : nullable(input))],
    ]),
  }

  return func([rootType, required ? options : nullable(options)], [library.server], {
    required: required ? 2 : 1,
  })
}

/** The exports of "rooklang/server", with the types of the library. */
export function serverExports(library: ServerLibrary): ModuleExports {
  const handler = rootEntry('handler', library)
  const serve = rootEntry('serve', library)

  serverEntries.set(handler, { kind: 'handler', library })
  serverEntries.set(serve, { kind: 'serve', library })

  return {
    values: new Map<string, Type>([
      ['html', func([STRING], [HTML])],
      ['reply', func([OPAQUE, nullable(REPLY_INIT)], [library.response], { required: 1 })],
      ['handler', handler],
      ['serve', serve],
      ['route', ROUTE_FUNCTION],
    ]),
    types: new Map<string, Type>([
      ['Html', HTML],
      ['Route', ROUTE_TEMPLATE],
    ]),
  }
}
