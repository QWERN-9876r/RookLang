# Changelog

**English** · [Русский](CHANGELOG.ru.md)

What changed in each version of `rooklang`: the language, the compiler, the runtime and the VS Code
extension. Rook 1.0.0 is released; [docs/roadmap.md](docs/roadmap.md) records the milestones
that led to it.

**Versions before 1.0.** A minor version (0.4.0) may break code that compiled before, and says how
to change it under **Breaking**. A patch version (0.3.5) never does: it adds and fixes only.

## 1.2.0

Rook 1.2.0 lets you run Rook code during compilation. For example, the compiler
evaluates `square(12)` below and emits `const size = 144;` in JavaScript.

```rook
comptime func square(n number) number {
  return n * n
}

const size = square(12)
console.log(size)
```

- Use `comptime func` for reusable calculations and `comptime { ... }` for a local computation, such as building a lookup table. Both can call ordinary functions from the same module.
- Use `quote` to generate typed `Code<T>` fragments. Insert a name with `$name` or a computed value with `${expression}`. The compiler checks the expanded code where it is used.
- Write `comptime dec` decorators with the public `rooklang/compiler` API. They can insert code into functions, register `onInit`, `onWrite` and `onChange` hooks and define typed tags, attributes and events. The generated JavaScript contains the resulting operations without the decorator itself.
- Browser components use `@dom` by default. The repository includes a [PixiJS adapter](packages/rook-pixi/index.rk) and an [interactive Three.js example](https://rooklang.tech/examples/three/) with a custom `<Canvas>`.
- The compiler recognizes the same TypeScript class across different `tsconfig.json` projects, including PixiJS `Texture`.
- VS Code completes compiler API methods, decorators, custom tags and attributes. Hover for type information or use `F12` to open the decorator declaration.

[Comptime guide](docs/comptime.md) · [Language specification](docs/spec.md)

## 1.1.1

- Rook reads public `.rk` sources from npm package `exports`. Re-exports preserve component types and `bind` properties. Importing `liquid-glass-rook/index.rk` no longer needs a `tsconfig.json` path mapping.
- Imports and re-exports can name directories with an `index.rk`. Resolve `./ui` from the current file and `/some/folder` from the nearest package root. `rook build` writes explicit paths to `index.js` in JS and declarations.
- Import diagnostics identify a missing package, a private subpath, a missing file or missing component information. `rook build --explain` shows the resolved source path and where the types came from.
- VS Code completes names and paths inside `import` and `export … from`. Auto-import shortens `./ui/index.rk` to `./ui`.

## 1.1.0

- Arithmetic on `int` and `int32` keeps integer types, including compatible literals, compound assignments, `++` and `--`. Overflow and fractional quotients now raise `RangeError`. Widen an operand to `number` first for fractional results.
- In `calibrated, err = raw + offset`, a range error goes to `err` and leaves the field unchanged.
- The compiler groups independent launches and reduces dispatch overhead for sequential `await go` and parts of a `go for`.
- The pool accounts for computation after a wait. Workers can take independent nested jobs and continuations.
- A private one-slot channel can become a variable. Verified producer and consumer pairs use a shared ring buffer where available.
- Inline worker modules include less runtime code and defer part of their initialization.

**When upgrading**, rebuild the application and workers together. A ready local `select` or immediate `default` now takes one await. Its branch can run earlier relative to a JavaScript microtask.

[rooklang 1.1.0 — goroutines, channels, select and measurements](docs/concurrency-1.1.md)

## 1.0.1

- Browser markup reflects a boolean `disabled` on `<fieldset>`. A bound `<select>` applies its
  value after creating or updating the options.
- `Array.isArray` narrows `unknown` to `unknown[]`. Object literals preserve their tag when
  several members of a union share it and the other fields identify the member.
- Typed array constructors preserve the backing buffer type. A `Float32Array` created from a
  list can be passed directly to WebGL `bufferData` in both the CLI and the playground.
- The Bun plugin resolves Rook runtime imports in browser and Bun bundles. Packed shared strings
  preserve multibyte UTF-8 data.
- `rook fmt` keeps the space in `if !ready` and `return [1]`. The style guide documents which
  conventions `fmt --check` verifies.
- Finite-key object maps use a union of string literals as their key type. Reads of optional
  entries produce a nullable value.
- Vite and webpack emit `.d.rk.ts` declarations during builds, under the configured output
  directory. Set TypeScript's `rootDirs` to include the matching output path. `rook init` adds
  this setting to new projects.
- The development runtime records goroutines, channels, mutexes and shared memory for the Rook
  DevTools profiler. Try it with Vite's dev server or `rook dev`.
- The HTTP cart example includes a shared protocol, a Rook client and API, and Bun builds for
  both targets. [Run the example](examples/http-cart/README.md)

## 1.0.0

The [1.x compatibility contract](docs/spec.md#compatibility-in-1x) defines the stable language,
commands and package APIs.

- Browser components can return `null`. Control flow in markup supports nullable and list
  refs. A ref can bind to the same root tag in every `return`.
- `rook build --explain` explains component function calls. `rook build --css` and the Vite
  plugin can emit CSS separately. Scope classes are added where selectors can match.
- `rook run` on Node reports deadlocks. `--trace` lists remaining goroutines, and workers
  use the names of their functions.
- Added benchmarks and fast paths for ready local channel and `select` operations.
- The playground checks standard JavaScript and DOM APIs against types generated from `.d.ts`.
- VS Code adds references, rename, parameter hints and formatting.
- `rook fmt` formats sources, and `rook init` scaffolds a Vite, Vitest and VS Code project.
- Vite generates `.d.rk.ts` declarations for TypeScript.
- Added `struct` values, mutexes and `Struct` snapshots. Sharing structures through `go`, `go for`
  and channels is part of the stable language contract. The generated `.fbs` schemas are
  implementation details. Server components remain experimental.

### Upgrading from 0.8.0

Replace the transitional forms removed in 1.0.

| 0.8.0                     | 1.0.0                     |
| ------------------------- | ------------------------- |
| `let names []string = []` | `let names string[] = []` |
| `[]byte(text)`            | `byte[](text)`            |
| `make([]float64, n)`      | `make(float64[], n)`      |
| `mount() { ... }`         | `mount { ... }`           |
| `get(@visible.shown)`     | `@visible.shown`          |

`JSON.parse` now returns `unknown`, and `unknown` in TypeScript declarations stays `unknown`
in Rook. Narrow a parsed scalar before using it, or decode JSON text directly into a checked
record. `decode<T>` returns both a value and an error.

```go
const value = JSON.parse("\"rook\"")
if typeof value == "string" {
    console.log(value.length)
}

interface User {
    name string
}

const user, err = decode<User>(`{"name":"Rook"}`)
if err == null {
    console.log(user.name)
}
```

`handler` and `serve` also check the props against the root component. Supply its required props
and match their declared types.

Update the `rooklang` dependency, run `rook check` over your Rook sources, then rebuild the whole
project with the updated package. For `rook build`, replace the generated JS, workers and
declarations together. For Vite, rebuild the bundle so it includes the updated runtime. Deploy
the rebuilt files and the runtime of the same version together.

## 0.8.0 — 2026-11-28

### Added

- `hook` shares logic between browser and server components. Calls are inlined into the
  component and use its reactivity and lifecycle.
- `store` creates independent instances of reactive state. Decorators provide context down
  the tree. The compiler infers requirements from decorator member reads, and an explicit
  list remains available as a contract for dynamic components.
- `rook check` checks files and their imports without emitting JavaScript. The terminal
  shows source excerpts for diagnostics, and VS Code shows declarations in the Outline.
- Cart examples cover local state, context, server synchronization, localStorage persistence
  and using a store from a hook.

### Breaking

- Generated code creates DOM elements with `document.createElement` and
  `document.createElementNS`. The runtime removes `$$element`. Rebuild code that used this
  helper before moving to the 0.8.0 runtime.

### Deprecated

These forms work during the migration period and produce a compiler warning.

| Old form                                                 | Replacement                                    |
| -------------------------------------------------------- | ---------------------------------------------- |
| `[]T`, including `[]byte(text)` and `make([]float64, n)` | `T[]`, `byte[](text)` and `make(float64[], n)` |
| `mount() { ... }`                                        | `mount { ... }`                                |
| `get(@visible.shown)`                                    | `@visible.shown`                               |

### Earlier breaking changes

- For cleanup previously written as `return () => cleanup(value)` inside `mount`, use
  `defer { cleanup(value) }` so that `value` is read at cleanup time.
- A component that mutates a property declares it with `bind` and receives it through
  `bind:property={value}`. To expose another module's component, use a re-export or give a
  constant a component type.

## 0.7.0 — 2026-11-09

What the move of the HTTP API of Breadcast to components on the server found
(`rook-0.6-report.md`).

### Breaking

- An array is written after the type of its elements, as in TypeScript: `string[]` instead of
  `[]string`, `byte[]("text")` instead of `[]byte("text")`, `make(float64[], n)` instead of
  `make([]float64, n)`. `?string[]` is an array or `null`, and an array of nullable strings is
  `(?string)[]`; the same parentheses take an array of functions, `(func() number)[]`. The old way
  is an error that says how to write it.
- The classes of the runtime start with a small letter after `$$`, as its other names do:
  `$$channels`, `$$topics`, `$$deque`, `$$safeHtml`, `$$answer` instead of `$$Channel`, `$$Topic`,
  `$$Queue`, `$$Html`, `$$Answer`. A component named `Queue`, `Channel`, `Topic`, `Html` or
  `Answer` is `$$Queue` in JS and took the name of the runtime, so its module failed to load. Code
  built by an earlier version is built again with this one.
- `make(...)` with a type is the value of the type, so a module that declares a value `make` and
  calls it with one name, `make(x)`, gets an error that asks to rename it. `make(x, 1)` is still a
  call of it.

### Added

- `make(T)` of any type is its value, which the compiler computes, so that no type is left in the
  JS: `make(File)` is `{ name: "", size: 0 }`, `make(File[])` is `[]`, `make(MyNumber)` is `0`; an
  interface gives an object of its fields without those that may be missing, a class whose
  constructor takes nothing `new Cart()`. A type without a value, a union or an interface with
  methods, is an error that says why.
- `make(T)` and `decode<T>(x)` in a generic `func` take T from the calls: a function called with one
  type gets the value in its body, one called with several or exported takes a function that makes
  it, `create(() => 0)`, and the type for decode, before its own parameters, and one never called is
  left out of the JS with a warning.
- A call may give type arguments, `create<number>()`: types in `<>` right before `(` are type
  arguments, and anything else is a comparison, as for `decode<T>(`.
- A generic function used as a value is an error when it needs T from its calls.

  `return (page Content<Html | Response>) => ...`, gets the body of the component as a function
  that it calls, so it decides whether the body runs and catches what it throws: an error boundary,
  `@fallback`, is a decorator written in Rook. A wrapper on the server may wait.

- `route("/users/:id", UserPage)` of `rooklang/server` gives a `Route<T>`, whose
  `match(pathname)` gives the page with the parameters of the path as its properties, or null. The
  compiler checks the parameters of the literal path against the properties of the page, both ways.
- `for i in 0..n` goes over the numbers from 0 up to n, without n; the end is computed once. It
  compiles to a loop of JS, and `{for}` of markup takes the array of the numbers.
- A parameter of a decorator with `public` is its public member:
  `dec http(public request Request, public ip string)`, read as `@http.request`.
- `handler(App, (request, server) => props)` gives the root the properties of each request, with
  up to two values that the platform gives after the request, as the server of `Bun.serve`. Their
  types come from where the function of `handler` goes, the `.d.ts` of `Bun.serve`, or are written;
  it gives `Promise<Response>`. `props` of `serve` may be such a function, which gets the
  `IncomingMessage` of `node:http`, and `serve` returns its `Server`.
- The arguments of the decorators of a component on the server read what it needs:
  `@guard(@api.secret) comp Page() needs api`.
- A component fits a type with more properties at the end, which the tag passes and it does not
  take: `Health()` fits `comp(id string)`. A function component gets the element of a ref and the
  functions of `bind:` as `this`, `$$Card.call({ $$root: el }, title)`, not after its properties.
- A generic component on the server infers its type parameters from its properties too:
  `<List items={[1, 2]} render={n => String(n)} />`.
- `new Promise(...)` without a declared type infers what it gives from the calls of `resolve`:
  `new Promise(resolve => resolve(1))` is a `Promise<number>`. A `resolve` that is not called or is
  passed on, `new Promise(resolve => setTimeout(resolve, 5))`, makes a `Promise<void>`.
- A function literal takes the types of its parameters from the only function of a union, as
  `props` of `serve` is an object or a function.
- `class` takes a `?string`, `class={look == "" ? null : look}`: null leaves the element without
  classes, in the browser too, where `className = null` would be the class "null".
- `indexOf`, `lastIndexOf` and `includes` of an array take where the search starts, and `fill` the
  start and the end.

### Fixed

- A guard with `needs` on a component in a table of the module, `const PAGES = [Page]`, said that
  the public members of the decorator it needs were not public: the decorators it needs are checked
  before it now.
- `try` of the children of a component on the server, `try await children()` of an error boundary,
  made a `Response` from below an error, `Error("[object Object]")`; it lets it go up now.
- An alias of an instance of a generic class imported from another module,
  `type NumberBox Box<number>`, asked for type arguments; a `.d.ts` names such aliases, so that a
  module that imports `NumberBox` without `Box` is valid TypeScript, for interfaces too.
- A parameter or a name of a decorator equal to a public member of a decorator it includes made one
  variable twice in the component; it is an error now that asks to rename one of them.

## 0.6.0 — 2026-11-06

Components on the server: the markup and the components of the browser write a backend too. This
part is experimental and may change in any release before 1.0; the design, with the reasons for
its decisions and what is not decided yet, is in [docs/server.md](docs/server.md).

### Added

- `"rook": { "markup": "html" }` in `package.json` makes markup a string of HTML, of type `Html`:
  text and attributes are escaped, attributes are checked as in the browser, and `<html>` gets a
  doctype. What only a page has, `onClick`, `bind:`, `ref`, `state` and `mount`, is an error with
  a hint. A server in the same repository as the browser code gets a `package.json` of its own.
- Components of the server are async functions: their bodies may `await`, a tag is the result of
  the component, waited for, and components side by side in markup render at the same time.
- A component of the server returns any value; its type is inferred, or written after the
  properties, `comp Users() []User`. A `Response` among the children of markup goes up and is the
  answer to the request; the other components still end, and their `defer` runs.
- Children are lazy, `Content<T>`: a function that renders them when called. Components take type
  parameters, `comp Logger<T>(children Content<T>) T`, inferred from the children of the tag, and a
  component type has a result, `comp(id string) Html`.
- Decorators of the server may `await`, an early `return` in their body is a guard that answers
  instead of the component, and a wrapper takes and gives a value of any type.
- `needs` on a component, `comp Header() needs session`, takes `@session` from a component above it
  in the tree of the request, and so does a decorator that needs another one. Where a component is
  used by its name, the compiler checks that one is there.
- `rooklang/server`: `handler(App)` is a function from `Request` to `Response` for Bun, Deno and
  Workers, `serve(App, { port })` runs it on `node:http`, `reply(value, { status, headers })` makes
  a response of a value, and `html(text)` marks trusted text as HTML. The answer is made from the
  value of the root: a `Response` as it is, `Html` as `text/html`, a string as text, `null` as 404,
  the rest as JSON.
- `rook run`, the Vite plugin and the plugin of Bun take `rooklang/server` from the compiler that
  runs, as they take `rooklang/runtime`.
- The browser compiler takes `{ markup: "html" }`, and knows `Request`, `Response` and `Headers` as
  types without `lib.dom`.
- The VS Code extension highlights `needs` after the result of a component,
  `comp Users() []User needs session`.

### The site

- A section of the guide, "Components on the server", with two examples: a blog with a layout, a
  404 that goes up and JSON, and a session, a guard and a generic logger.
- The server of the site, `site/server/main.rk`, is written with components of the server.
- A program of the site that imports `rooklang/server` is compiled with markup as HTML.

## 0.5.0 — 2026-10-31

What a team that builds a browser game in Rook, with Bun and Vite, found missing or broken.

### Breaking

- A component changes a property that is not bound neither by assigning it nor in place:
  `todo.done = true`, `bind:value={todo.title}` and `items.push(x)` on a property are errors, since
  the object is the parent's and its markup did not know of the change. Declare the property bound,
  `comp TodoItem(bind todo Todo)`, and pass it with `bind:todo={todo}`; the item of a `{for}` loop
  can now be bound so.
- `export const Rows = Inner` of a component without a type is an error: its `.d.ts` lost the
  properties. Write `export { Rows } from "./rows.rk"`, or give the constant a component type.

### Added

- Default values of the parameters of functions, methods, constructors, `func` literals and arrow
  functions, as properties of components have them: `func greet(name string = "you", times = 1)`.
- Rest parameters, `func log(level string, ...parts []any)`, and in function types,
  `func(string, ...[]any)`.
- Tagged templates, `` sql`select * from users where id = ${id}` ``, checked against the parameters
  of the tag.
- `export { Row, Rows } from "./rows.rk"` and `export * from "./rows.rk"`, with components,
  decorators and state.
- Object destructuring in `const` and `let`: `const { name, size: bytes, ...rest } = file`.
- Methods in object literals: `{ fetch(req Request) Response { ... } }`.
- `x!` takes a value not to be `null`, as in TypeScript.
- `void`, for `Promise<void>` in interfaces and generics, and `never`, the result of a function
  that never returns; a call of one narrows types as `throw` does, `process.exit(1)` included.
- `bind:item={item}` for the item of a `{for}` loop: changes in place update the list, and a new
  value replaces the item in it.
- Imports of `.rk` and `.ts` modules by the aliases of `package.json` (`"imports"`, `#ui/button.rk`)
  and of `tsconfig.json` (`"paths"`, `@/ui/button.rk`) are typed, and built with `.js`.
- A conditional expression can be split with `?` and `:` at the start of the lines.
- `func(a, b number) number` groups the parameters of a function type.
- An object type is the result of a function when its body follows, `func names() { [string]: string } { ... }`.
- `type` is a keyword only before the name of a type at the start of a statement: variables,
  parameters and fields can be named `type`.
- The npm package has the changelog.

### Fixed

- A function of a component that changes state and that markup gives to a child, `act={copy}`,
  or that an arrow given to it calls, `act={() => show("x")}`, updates the markup: it was taken for
  code that renders, which updates nothing.
- Importing `describe` and `it` from Vitest overflowed the stack, then took two minutes: the types of
  `.d.ts` files that refer to themselves are substituted when they are used. Messages print a long
  type inside another one as `{ ... }`.
- The types of `@types/bun`: the global `Bun` and the module `bun` were untyped, and the options of
  `Bun.serve({ fetch: req => ... })` give `req` its type.
- A callback whose result in a `.d.ts` is `any` or `void | T`, `ws.onopen = () => { ... }`, and a
  function whose result is `any` may end without `return`.
- A line that ends with `>` of type arguments, `votes Map<string, number>`, ends the declaration.
- A field of a class sees a constant of its module with a written type or a literal value,
  `limit = LIMIT`.
- Clearer errors for `` `${x++}` ``, type arguments in a call, `load<number>(1)`, and several
  results of a conditional expression, `a ? two() : one()`.

### The site

- The site is deployed with each release of npm, not with each push to `main`, so it describes the
  version that `npm install` gets.

## 0.4.2 — 2026-10-31

### Fixed

- A function literal given to a child component, `<Plus add={() => { items++ }} />`, updates the
  markup each time it is called. When the state it read changed, the parent gave the child the
  function again, written without its updates: from the second call on, the state changed but the
  page did not. A function declared with `func` in the body was not affected.

## 0.4.1 — 2026-10-30

### Added

- Bun: the plugin `rooklang/bun`, preloaded with `preload = ["rooklang/bun/register"]` in
  `bunfig.toml`, compiles `.rk` modules when they load, for `bun app.rk`, imports from TypeScript,
  `bun --hot` and `bun test`, goroutines included. `rook run` under the runtime of Bun,
  `bun --bun rook run app.rk`, runs the program in Bun, `--watch` too; it used to fail on
  `registerHooks`, which Bun does not have.
- The VS Code extension has the version of the package it carries, 0.4.1, and the stores get each
  release: it was 0.1.0 there, with the compiler of 17 October. When the `rooklang` installed in a
  project is older than its copy, which then checks the files with errors for newer syntax, the
  status bar marks it and the extension offers to install the new version with the package
  manager of the project.

### Fixed

- A worker of `go` that fails before it starts, as when its module does not load, fails the calls
  that wait for it: they used to wait forever while the pool started worker after worker.

## 0.4.0 — 2026-10-29

### Breaking

- `mount` is written without parentheses, like `effect`: `mount { ... }`. `mount() { ... }` is an
  error that shows the new form.
- `mount` cleans up with `defer`, as an effect does, and returns nothing: write
  `defer clearInterval(timer)` instead of `return () => clearInterval(timer)`. `defer f(x)` takes
  `x` at once; for a value that comes later, `defer { editor?.dispose() }` reads it when it runs.

- A public member of a decorator is read as `@visible.shown`, without `get`: `get(@visible.shown)`
  is now an error that shows the new form. Decorators are experimental, so the old form is not kept.
  Write `@visible.shown` everywhere, in markup too: `{if @visible.shown { ... }}`.

### Added

- State of a module (experimental): `state items []Item = []` or `export state` at the top level
  of a module is shared by its components. The components that read it are updated when it changes
  anywhere in the module, through names that refer into it too (`for item in items`); they listen
  while they are on the page. Other modules read it and change it only with the functions of its
  module: `items.push(x)` there is an error that says so.
- Bound properties (experimental): `comp Drawer(bind open bool = false)` changes `open` as its
  state, and `<Drawer bind:open={menu} />` writes the changes, in place ones too, into the parent's
  `menu`. Without `bind:` the property is the component's own state.
- `class` takes a list of classes, `class={[styles.tab, active ? styles.active : null]}`: `null`s
  and empty strings are left out.
- A `bool` in `aria-*` and other attributes without a DOM property is written as `"true"` or
  `"false"`, as ARIA expects; this is now documented and tested.

- A decorator can include others: `dec card(title string) includes framed(title), likes { ... }`
  applies them with it, above its own body, and their arguments see its parameters. The component
  reads their public members through it, `@card.count`; `@card` counts as `@likes` applied, for
  `needs` and for applying twice. An exported decorator cannot include others yet.
- `public ref` in a decorator: the component reads the element of the wrapper as `@framed.box`.
  The ref is read-only, its element is not: `@framed.box.title = "Card"`.
- A `derived` of several statements is a block that returns the value:
  `derived summary string { ...; return text }`. The type may be left out, and is then inferred
  from the `return`s. In JS the block becomes a function, called first and by the updates of what
  it reads; assigning state in it is an error. A `{` after the name of a `derived` now starts the
  block, so an object type goes in parentheses there: `derived p ({ x number }) = ...`.
- Tagged unions (experimental): comparing a tag, a field with a literal type in every member of a
  union, narrows the union. After `if d.kind == "courier"` the fields of `Courier` can be read, and
  so in `else`, after a branch that returns, in `switch d.kind` and in `{if}` and `{switch}` of
  markup. An object literal where such a union is expected is checked as the member its tag
  chooses: `{ kind: "pickup", shop: "Main st." }` fits `Pickup | Courier`, and a kind of no member
  is an error that lists the kinds.
- Paths of data fields from a variable, a parameter, `state`, `derived` or a module `const` narrow
  like the variable: `if user.boss != null` gives `user.boss.name`, without an intermediate
  `const`; `typeof` and `instanceof` narrow them too. An assignment to the path, its start or its
  tag ends the narrowing, one to another field does not; getters, `a[i]` and `?.` are not paths.
  The hint for a nullable
  `<page.other />` now shows `{if page.other != null { <page.other /> }}`.
- Keys of lists in markup: `{for todo in todos with key todo.id { ... }}` finds the blocks again
  by the key, so a list loaded again from a server keeps its blocks and the state of the
  components in them.
- The browser compiler, which the playground uses, knows `AbortController`, `AbortSignal` and
  `ImageData` as types too: `signal AbortSignal` compiles there.
- The VS Code extension checks a file with the `rooklang` installed next to it, so the editor shows
  the errors of the version that `rook build` runs; in an untrusted workspace, and without an
  installed one, it uses its own copy. The status bar shows which compiler checked the file.
- [docs/roadmap.md](docs/roadmap.md): the milestones that led to the released Rook 1.0.

### Fixed

- The error of `decode` for a union names the member whose tag fits: `{ "kind": "square" }` of
  `Circle | Square` gives `side: missing`, not `kind: expected "circle", got "square"`. A tag that
  fits no member lists all of them: `kind: expected "circle" | "square", got "oval"`.
- A literal type or a union of them, `type Status "shown" | "aborted"`, goes into an attribute
  without a DOM property, `data-status={status}`.
- With `runtime: "inline"`, as in the playground, a function of the program named like one of the
  runtime, such as `check`, no longer replaces it.

## 0.3.4 — 2026-10-26

### Added

- `decode<T>(json)`: checks JSON from outside against a type when the program runs.
- `try` as an expression: what JS throws becomes the error value.
- `error(msg, err)` wraps an error, as `%w` of Go.
- `signal(...)`, `done(abortSignal)` and `abortSignal(ch)`: signals of the process and cancellation
  as channels.
- Topics, `topic<T>(name)`: values between the tabs of a site.
- `for` over async iterables: streams of Node, `readline`, cursors.
- `data class`: instances that go to goroutines with their class and methods.
- Getters and setters, `readonly`, `abstract` classes, `if` with an initializer, labels, regular
  expression literals.
- Source maps: stack traces, in goroutines too, show the lines of the `.rk` file.
- `rook run --watch`: runs the program again when a file of it changes.
- Goroutines run under Vitest, which tests `.rk` modules with the Vite plugin.
- The VS Code extension completes names that other `.rk` files of the package export and adds
  their imports, and offers a quick fix that imports an undefined name.

### Fixed

- An array, a string or a `Set` goes where a `.d.ts` expects `Iterable<T>`.
- The type parameters of a tuple `[K, V]` of a `.d.ts` are inferred by position:
  `new Map([["a", 1]])` is a `Map<string, number>`.

## 0.3.3 — 2026-10-18

### Breaking

- In `const user, err = load(id)` of a function of `(User, error)`, `user` is a `?User` until
  `err` is checked: such a function may now `return null, err`. Check the error before the value,
  `if err != null { return }`.

### Changed

- `go for` splits the array into four parts per processor, each to the first free worker.
- `for i, x in items` over an array goes over its indexes instead of the pairs of `entries()`,
  which is faster.

### Fixed

- `for i, c in s` over a string numbers its characters instead of throwing a `TypeError`.
- The workers of `rook run` no longer load the compiler.

## 0.3.2 — 2026-10-17

### Breaking

- The compiled code imports its runtime from `rooklang/runtime` instead of having it in every
  module, so `rooklang` is a dependency of the project, not only of the build:
  `npm install rooklang`.

### Added

- Queues: `queue T`, made by `queue<T>()` and `queue<T>(items)`.
- Streams and channels: `chan(stream)` and `stream(ch)`.
- The VS Code extension, published from CI.

Earlier versions are in the history of the repository.
