# Rook 1.2.0

**English** · [Русский](roadmap.ru.md)

Rook 1.2.0 evaluates `comptime` functions and blocks during the build. Use `quote`
to generate typed code and `comptime dec` to extend functions, state updates and
component markup. Browser components use `@dom` by default. See the
[comptime guide](comptime.md) and the [changelog](../CHANGELOG.md#120).

Rook 1.1.1 resolves public `.rk` sources through npm package `exports` and looks up `index.rk`
when an import names a directory. VS Code completes names and paths in re-exports. The compiler
reports the cause of a failed import on the import itself.

Rook 1.1.0 is a minor release under the 1.x compatibility contract. It needs no new syntax or flags,
but changes checked integer arithmetic, how the pool schedules goroutines and when a ready `select`
runs its branch.

## What shipped in Rook 1.1.0

- Checked arithmetic on `int` and `int32` keeps the integer type. Overflow and a fractional quotient
  raise `RookRangeError`; widen an operand to `number` for a fractional result. In
  `calibrated, err = raw + offset` a range error goes to `err` and the field keeps its old value.
- The compiler groups independent `go` launches in one plan and can send several calls in one
  message. The pool accounts for work after `await` and can give an independent numeric calculation,
  including one after a mutex is released, to a free worker. Workers can also share nested work and
  continuations.
- A private one-slot channel can become a variable, and a recognized producer and consumer pair can
  use a shared ring buffer when the platform supports it. Browsers need cross-origin isolation;
  otherwise the ordinary queue works the same way.
- An inline worker module is smaller, and part of its initialization is deferred until first use.
  See the [1.1.0 concurrency notes](concurrency-1.1.md) for measurements.
- A ready local `select` or immediate `default` runs its branch after one `await`, without the extra
  microtask of 1.0.1. Rebuild the application and its workers together when upgrading.

The full list and upgrade notes are in the [changelog](../CHANGELOG.md).

## Rook today

Rook does not try to be a wider TypeScript. Its place is **real threads in the browser and in Node,
checked by the compiler, and UI without a framework, in a language that compiles to readable
JavaScript you can keep.**

### What is already there

| Concern                                            | How it is                                                                                                                                                                                          |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goroutines are an emulation on the event loop      | `go f(x)` runs `f` on another thread, a Web Worker or a Node worker thread. Inside a thread, channels and `select` work on its event loop, as `async` code does.                                   |
| Data races, as in Go                               | What goes to another thread is copied (`structuredClone`) or moved with `transfer(x)`, and the compiler checks that it can be. Memory is shared only through a `SharedArrayBuffer` made for it.    |
| The runtime makes the bundle bigger                | A module imports only the functions of `rooklang/runtime` its code uses; a program without channels, goroutines or markup imports none, and the runtime is included only where a feature needs it. |
| There are no libraries                             | Rook imports any JS module and takes the types from TypeScript declarations (`.d.ts`, `@types/*`): the libraries of Rook are those of npm.                                                         |
| A Rook component cannot go into a React or Vue app | `@html-tag` makes a component a web component, a custom element that React, Vue, Svelte and plain HTML use as any other.                                                                           |
| TypeScript code cannot use Rook modules            | `rook build` writes a `.d.ts` next to each `.js`.                                                                                                                                                  |
| Debugging is blind                                 | Source maps: stack traces, in goroutines too, and debuggers show the lines of the `.rk` file.                                                                                                      |
| Builds and tests                                   | The Vite plugin `rooklang/vite`; Vitest runs Rook code, goroutines included.                                                                                                                       |

### Not locked in

Rook compiles to readable JavaScript with the same names and structure. A project can build its
`.rk` files once with `rook build` and go on in JS. What stays is the `rooklang/runtime` import of
the code that uses channels, goroutines or markup: plain JS under the MIT license, which can be kept
as a dependency or copied into the project. This is a promise of the language, and the guide shows
how (the section "Rook in an existing project").

## History: Rook 1.0 milestones

### Phase 0 — say what is there _(done)_

- This roadmap, here and on the site.
- A section of the guide on using Rook in an existing project: a `.rk` module in a Vite project, a
  Rook component in a React app, and leaving Rook with the generated JS.

### Phase 1 — stability _(done)_

- [CHANGELOG.md](../CHANGELOG.md). In 0.x a minor version may break code, a patch version never
  does. _(done)_
- The specification marks experimental features and defines the stable language contract. _(done)_
- The transitional 0.x forms are removed. See the [changelog](../CHANGELOG.md) for replacements.
  _(done)_
- Snapshots of the generated code for the examples of the site and of `examples/`, so that every
  change of the output shows in the diff. _(done: `tests/output/`)_
- Comments of the source in the generated code, so that the JS a project keeps is documented.
  _(done)_
- The open questions on browser components were decided: the threshold of inlining stays a
  constant, and the names of `@keyframes` stay global. _(done)_ The remaining language scope
  shipped in 1.0.

### The language in 1.0

These are the language decisions that shipped in 1.0, documented in
the [language specification](spec.md).

- Keys of lists in markup: `{for todo in todos with key todo.id { ... }}`. _(done)_
- A union of interfaces narrowed by a field of a literal type: `if d.kind == "courier"` gives
  `d.address`, and `{ kind: "pickup", shop: "..." }` fits the union. _(done, with the narrowing
  of paths: `order.delivery.kind`)_
- `derived` of several statements: `derived total number { ... return sum }`. _(done)_
- Combining decorators, and `public ref` in decorators: `dec card() includes framed, likes`.
  _(done)_
- A browser component can return `null` to a nullable wrapper or render nothing. _(done)_
- Refs in `{if}`, `{switch}` and `{for}`, and one ref to identical root tags in several `return`s.
  _(done)_
- `rook build --explain` shows where and why a component became a function. _(done)_
  Mutations in external JS do not trigger markup or effect updates. This is a documented limitation,
  not an unfinished release gate.
- Server components: HTML strings, any result, lazy children, decorators as guards and context
  ([server.md](server.md)). _(done)_
- `rook build --css` and Vite can emit styles to a separate file. Elements receive the scope
  class where a selector can match them. _(done)_
- Root props in `handler` and `serve` are checked against the component. `JSON.parse` returns
  `unknown`. The playground uses compact types generated from the standard `.d.ts` files.
  Known globals without a declaration have type `unknown`. _(done)_

### Phase 2 — tools _(done)_

- The language server: hover with the type, go to definition and document symbols in Rook sources.
  _(done)_
- The language server: find references, rename and signature help.
- `rook fmt`: one style, no options, as `gofmt`; and formatting in the editor. _(done)_
- `rook check`: type checking only, for CI and pre-commit hooks. _(done)_
- `rook init`: a new project with Vite, Vitest and the settings of VS Code. _(done)_
- The Vite plugin generates `.d.rk.ts` for imports of `.rk` modules from TypeScript. _(done)_

### Phase 3 — debugging goroutines _(done)_

- `rook run` on Node reports deadlocks with waiting operations and source lines.
- `rook run --trace` on Node lists goroutines that are still alive when the process exits.
- Workers are named after their goroutine functions.

### Phase 4 — performance _(done)_

- The [benchmarks](../bench/README.md) compare channels, `select`, goroutines, `go for` and markup
  updates against handwritten JS. CI compares two compilers on the same runner. The site displays
  the [published measurements](../bench/baseline.json).
- Measurements led to fast paths for ready local operations on buffered channels and for
  a local two-case `select`.

## Rook 1.0.0 — released 2026-12-03

Rook 1.0.0 was released on 3 December 2026. Every release gate below was met:

- the [compatibility contract](spec.md#compatibility-in-1x) defines the stable core and public tools,
  and the compiler accepts the 1.0 syntax;
- everything in "The language in 1.0" shipped;
- the language server has navigation and rename; there are `rook fmt`, `rook check` and
  `rook init`;
- deadlocks are reported and goroutines left alive are shown;
- benchmarks run in CI, and their numbers are on the site;
- the guide shows how to bring Rook into a project and how to leave it;
- the [upgrade guide](../CHANGELOG.md#upgrading-from-080) is ready, and the
  [release checks](../.github/workflows/release-check.yml) pass on the release commit.
