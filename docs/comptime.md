# Rook comptime

**English** · [Русский](comptime.ru.md)

This guide follows a Rook program from compile-time evaluation to the JavaScript that runs in the browser. See the [language specification](spec.md) for the full rules and the [implementation history](#implementation-history) for the original plan.

Run the examples from the repository root with `npm run rook -- run site/examples/comptime.rk` and `npm run pixi:dev`. The [VS Code extension](../editors/vscode/README.md) offers compiler API completion, decorator definitions and types for custom tags and attributes.

## Values and code

### Compile-time evaluation

Declare a `comptime func` at module scope and call it directly. Every call is evaluated
during compilation. An ordinary function can participate in evaluation and also run at
runtime. Here the compiler substitutes 144 and removes both functions.

```rook
func square(x number) number {
  return x * x
}

comptime func area(side number) number {
  return square(side)
}

const size = area(12)
console.log(size)
```

Supported values are numbers, strings, booleans and null. Evaluation supports local
and module constants, arithmetic, comparisons, logical operators, branches and recursion.
Supply every argument explicitly. Calls must target functions in the same module and
return one scalar. Exporting a compile-time function, evaluating effects or reading runtime
values produces a diagnostic. The module budget is 100,000 steps, with expression depth
limited to 128 and strings limited to one million UTF-16 code units.

A `comptime { ... }` block is an expression. Its result type comes from the context
or is inferred from its returns. Evaluation must return one value. The block can
call ordinary functions and use known constants. Here the compiler substitutes
the array `[0, 1, 4, 9]`.

```rook
func square(x number) number {
  return x * x
}

const table = comptime {
  let values number[] = []
  for let i = 0; i < 4; i++ {
    values.push(square(i))
  }
  return values
}

console.log(table)
```

Blocks support local `let` and `const`, single-variable assignment, compound
arithmetic assignments, `++`, `--`, `if` and `for` loops with or without a condition.
Arrays support indexing, `length` and `push` on arrays created in the current block.
Give an empty array a type. Nested blocks may read outer locals. Mutating outer
variables or arrays is forbidden. Results can be scalars or nested arrays of
scalars. A module can materialize up to 100,000 result nodes with array nesting
limited to 128.

### Typed code

Inside `comptime`, `quote { ... }` builds a value of type `Code<T>`, where `T`
is the result type of the expression. A call from runtime code captures the
entire expression of type `T` for a `Code<T>` parameter. Inside `comptime`,
pass a code fragment such as `quote { 2 }`. Ordinary parameters require
known values. The call below expands to `left + 24`.

```rook
comptime func move(x Code<number>, index number) Code<number> {
  return quote { $x + ${index * 8} }
}

let left = 10
const position = move(left, 3)
console.log(position)
```

Rook evaluates `$name` and `${expression}` during compilation. Values become
literals. Code fragments retain their expression precedence. Each occurrence
inserts a separate copy. In `$x + $x`, a call to `next()` runs twice. To evaluate
it once, bind a local variable in the generated block. Outside `quote`, `$x`
is an ordinary identifier.

Statement sequences and calls without a result have type `Code<void>`. Use them
as standalone statements. Template locals and parameters get fresh names for
each expansion. The compiler checks the expanded code again and reports an
error if shadowing changes the binding of an external name. Use splices to
compose nested fragments. Expansion shares the `comptime` result node limit.

A regular function used at both stages stays in the output. For example, adding `console.log(square(size))` to the first program keeps `square` for the runtime call. The compiler still replaces `area(12)` with `144`.

## Compiler API and decorators

### Compile-time decorators

Declare `comptime dec` at module scope. Its first parameter receives a description
of the target from `rooklang/compiler`. Use `Function` for a function and
`Component` for a component. Supply the remaining arguments explicitly in
`@name(...)`. They must be known at compile time. Here the compiler inserts
`console.log("cube")` at the start of the function. The decorator and compiler
API import disappear from the JS.

```rook
import { Function } from 'rooklang/compiler'

comptime dec traceCall(target Function) {
  target.before(quote { console.log(${target.name}) })
}

@traceCall
func cube(n number) number {
  return n * n * n
}

console.log(cube(3))
```

- Both targets expose `name`, `before(code Code<void>)`, `diagnostics.error(message)`
  and `diagnostics.warning(message)`. Diagnostics point to the decorator use.
  Insertions run in source order, from top to bottom.
- A function exposes `params` and `result` (the result type as text). The
  `replace` method takes a quoted expression and replaces the function body
  with a return of that expression. The compiler checks the type at the insertion
  site. Two replacements of the same function are an error.
- A component exposes `props` and `states`. Parameters and states expose `name`
  and `type` (the type as text). A parameter also exposes `value`, a code fragment
  referring to the parameter. For example, `${target.params[0].value}` within a
  quote inserts a reference to the first parameter. Use `for x in items` to iterate.
- Import an `export comptime dec` by name from a Rook module. For npm packages,
  expose the `.rk` source path through `exports` in `package.json`. The bounded
  `comptime` evaluator runs the decorator. A package may use local functions for
  computations. The compiler checks generated references in the consuming module.

### State hooks

`target.states` describes the component's own `state` variables. A decorator
can register hooks for each variable. During compilation the compiler calls
the supplied arrow function with a code fragment that reads the current
state value. The function returns `Code<void>`. In this example,
`console.log("count", count)` runs after `count++`.

```rook
import { Component } from 'rooklang/compiler'

comptime dec trace(target Component) {
  for field in target.states {
    field.onWrite((value) => quote {
        console.log(${field.name}, $value)
      })
  }
}

@trace
comp Counter() {
  state count = 0
  return <button onClick={count++}>{count}</button>
}

document.body.append(<Counter />)
```

- `onInit` runs once per instance immediately after the state declaration.
- `onWrite` runs after a write, including a repeated assignment of the same value.
  This covers assignments, increments, `bind:` and object and array mutations
  recognized by Rook, including those through aliases.
- `onChange` runs after `onWrite` when the new value differs from the previous one
  according to `Object.is`. Mutating an array preserves its identity. Replacing
  it with another array triggers the hook.
- `afterUpdate` runs after derived values, dependent markup and effects have
  updated. Writes before markup creation run `onWrite` and `onChange` and skip
  `afterUpdate`.

Within each phase hooks run in registration order. A single assignment to several
variables runs the hooks of each affected state once. Writes inside a called
function are handled at the write site. The compiler checks inserted code in the
component's context. Direct writes to component state from a hook are forbidden.
Use hooks for observation, including calls to helpers that leave state untouched.

The [state hook example](../site/examples/state-hooks.rk) logs writes. The compiler emits the log at the write site. It can inline the update or share an update function between several writes.

## Markup

### DOM operations

The [rook-dom decorator](../packages/rook-dom/index.rk) defines operations on
ordinary DOM nodes. A component with `@dom` keeps standard tags, types,
attributes, SVG, bindings and update rules.

```rook
import { dom } from 'rook-dom'

@dom
comp Counter() {
  state count = 0
  return <button onClick={count++}>Clicks {count}</button>
}
```

When a schema registers no custom tags through `markup.element`, the compiler
applies its operations to DOM markup. `markup.create(tag)` creates an HTML
element. `markup.text(value)` creates a text node for changing text, and
`markup.updateText(node, value)` updates that same node. Static strings can
go directly to `markup.append(parent, child)`. The compiler batches adjacent
insertions for the standard `append` call. `markup.event(node, name, handler)`
receives the DOM event name, such as `"click"`. `markup.remove(parent, child)`
detaches a node when a branch, list or content changes. Each operation takes a
callback returning `quote`. The compiler checks the expanded code against the
operand and result types.

```rook
import { Component } from 'rooklang/compiler'

export comptime dec dom(target Component) {
  const markup = target.markup
  markup.create((tag) => quote { document.createElement($tag) })
  markup.text((value) => quote { document.createTextNode($value) })
  markup.updateText((node, value) => quote { $node.data = $value })
  markup.append((parent, child) => quote { $parent.append($child) })
  markup.event((node, name, handler) => quote {
      $node.addEventListener($name, $handler)
    })
  markup.remove((parent, child) => quote { $child.remove() })
}
```

### Custom markup

A `comptime dec` registers tags with `target.markup` before the compiler checks
the component's markup. The schema applies only to that component. Here
`<text>` has type `Label` and `fontSize` has the type of `size`. In ordinary
`<svg>` markup, `<text>` retains its SVG meaning.

```rook
import { Component } from 'rooklang/compiler'

class Label {
  text string = ''
  size number = 16
}

comptime dec scene(target Component) {
  const text = target.markup.element('text', Label)
  text.property('fontSize', 'size')
}

@scene
comp Caption() {
  return <text fontSize={20}>Hello</text>
}
```

- `markup.element(name, Constructor)` takes a lowercase tag name and a typed
  constructor. Public writable instance properties become attributes.
  `element.property(name, path)` adds an alias for a path such as
  `style.fontSize`. Methods and read-only properties are excluded. Write
  attributes explicitly.
- `element.event("onTap", Tap)` gives `event` the instance type of `Tap`.
  A public function field such as `onTap` also defines an event using the
  type of its first parameter. Both handler bodies and supplied functions
  are checked.
- `element.children(Node)` accepts nodes of type `Node` and its subclasses.
  A `children Node[]` field can supply the type. A node with a string `text`
  property and no child type accepts text and numbers. Other nodes without
  a child type take no children.
- `markup.result(Node)` sets the component result type. Otherwise the compiler
  infers it from returned elements. `markup.children(Node)` gives a
  `children Content` parameter the type `Node[]` inside the component.
  This lets a component with a `<canvas>` root accept scene nodes.
  Inserting a scene node directly in DOM markup is an error.

The compiler uses `new Constructor()`, assigns properties, writes handlers
to fields such as `onTap`, and pushes children into `children`. The [PixiJS decorator](#pixijs-decorator) supplies operations through `quote`.

`markup.create((tag) => quote { ... })` supplies one creation expression.
The tag operand holds the tag name. For `onTap`, the event operation receives
`"tap"`. The compiler checks the expanded operations against the node types
and emits them in JS. State changes update dependent properties and text.
Dynamic child blocks rebuild in markup order. Removing a block detaches its
children before cleaning up the nodes it owns. `markup.children` passes an
array of nodes without a DOM fragment.

### PixiJS decorator

The package registers three tags. For `text`, the `content` operation writes to `Text.text` even though PixiJS also exposes a `children` array. `fontSize` and `fill` address fields of `style`. The event operation sets `eventMode` only on nodes with a handler.

```rook
import { Component } from 'rooklang/compiler'
import { Container, FederatedPointerEvent, Sprite, Text } from 'pixi.js'

export comptime dec pixijs(target Component) {
  const markup = target.markup
  const container = markup.element('container', Container)
  container.children(Container)
  container.event('onPointerTap', FederatedPointerEvent)
  const sprite = markup.element('sprite', Sprite)
  sprite.event('onPointerTap', FederatedPointerEvent)
  const text = markup.element('text', Text)
  text.property('fontSize', 'style.fontSize')
  text.property('fill', 'style.fill')
  text.event('onPointerTap', FederatedPointerEvent)
  text.content((node, value) => quote { $node.text = String($value) })
  markup.result(Container)
  markup.append((parent, child) => quote { $parent.addChild($child) })
  markup.remove((parent, child) => quote { $parent.removeChild($child) })
  markup.event((node, name, handler) => quote {
      $node.eventMode = 'static'
      $node.on($name, $handler)
    })
  markup.destroy((node) => quote { $node.destroy() })
}
```

### End-to-end example

```rook
import { pixijs, Canvas } from 'rook-pixi'

@pixijs
comp View() {
  state count = 0
  return <container>
    <text x={20} y={20} fontSize={32} fill="#ffffff" onPointerTap={count++}>{count}</text>
  </container>
}

export comp Board() {
  return <>
    <h1>Board</h1>
    <Canvas><View /></Canvas>
  </>
}
```

The [rook-pixi package](../packages/rook-pixi/index.rk) and [example](../examples/pixi.rk)
use PixiJS 8.18.1. Run `npm run pixi:dev` to open the example.
`npm run pixi:check` bundles it with Vite and checks the changed pixels after
a tap, text identity, listener cleanup, removal during initialization and
shared texture ownership in Chrome.

The generated `View` constructs `Container` and `Text`, assigns `style.fontSize`
and `style.fill`, listens for `pointertap` and updates `text` after writing
`count`. The scene imports only the constructors it uses and `Canvas`.
The decorator runs at build time.

### Crossing targets

The bridge uses a second decorator. It specifies the child type independently of the HTML result.

```rook
import { Component } from 'rooklang/compiler'
import { Container } from 'pixi.js'

comptime dec scene(target Component) {
  target.markup.children(Container)
}
```

The [Canvas implementation](../packages/rook-pixi/index.rk) applies `@scene` to the component and sets up its lifecycle in `mount`.

`View` returns a PixiJS `Container`. `Canvas` receives a `Container[]` through `children Content` and returns an HTML canvas. The compiler rejects a scene node inside a DOM `div` and a DOM node inside `Canvas`.

Rook creates the children before mounting. Once the canvas is connected, `Canvas` runs `Application.init()` and adds the children to the stage. If removal happens during initialization, the application is destroyed when initialization finishes. The initial list is attached once. State inside `View` can still update the existing text. Replacing the list of children of a mounted `Canvas` does not resynchronize the stage. Sprite destruction preserves shared textures.

## Verification

- `npm run dom:check` compares implicit and explicit `@dom` and reports byte counts and compilation times. The 37 examples in the default switch produced identical JS totaling 147,392 bytes per variant.
- `npm run check` checks the compiler, editor, generated snapshots, fake DOM and server rendering. `npm run site:build` prerenders the bilingual guide.
- `npm run pixi:check` uses Chrome and PixiJS 8.18.1 to test rendering, events and cleanup.

## Implementation history

The following plan records the nine stages that led to the current implementation. The sections above describe the supported API.

### Original plan

Each step should ship with positive and negative tests. Keep the existing DOM path until the public API passes the same behavioral and output tests.

1. **Evaluation.** Extend lexer, AST, parser, walker and checker. Add a portable evaluator with resource limits. Test recursion, ordinary calls at both stages, unavailable inputs, cycles and arithmetic parity. Verify that only the runtime call retains its function.
2. **Blocks and constants.** Define scope, return types and materialization of supported values. Test loops, local mutation, shadowing and rejection of unsupported values. Compare CLI and browser output.
3. **Typed quotes.** Implement both splice forms, binding hygiene, imports and source mapping. Test nested expressions, precedence, repeated side effects, name collisions and type errors at the call site.
4. **Compiler API.** Resolve `comptime dec` separately from ordinary `dec`. Expose declaration inspection, diagnostics and typed expansion. Test a function transformation outside markup, decorator conflicts, npm imports, isolation and cache invalidation.
5. **State hooks.** Connect to `codegen/reactive.ts` and `codegen/updates.ts`. Test a trace decorator on direct writes, helper calls and batches. Check the order and number of effects, including writes before mount.
6. **Typed markup.** Add local schemas to the checker and editor. Type results and children separately. Test overlapping SVG and scene tags, invalid attributes, events, completions and cross-target errors.
7. **Target operations.** Extract operations from `codegen/creation.ts`, `elements.ts`, `attributes.ts` and `components.ts` incrementally. Exercise insertion, reordering, updates and cleanup with a small test target. Require unchanged existing JS snapshots.
8. **External PixiJS package.** Build the example through public APIs only. Run a real canvas smoke test and deterministic scene tests. Verify click updates, teardown races, resource ownership and absence of unused imports or runtime dispatch.
9. **DOM parity.** Implement DOM rules in Rook. Compare both paths with `tests/output/`, `tests/fake-dom.ts`, server tests and the site. Review any output differences and measure build time and emitted size before switching defaults.

For each language change, update both specifications, guides and examples, the formatter, editor grammar and site highlighter. Run `npm run check` and, for site changes, `npm run site:build`.

### Original design questions

- **Steps 1–2.** Confirm block syntax, supported values, evaluator limits and rules for ordinary functions with effects.
- **Step 3.** Choose the code type spelling, argument capture, evaluation count, nested quotation and statement insertion rules.
- **Steps 4–5.** Settle public signatures, phase visibility, decorator order, hook semantics and extension permissions.
- **Steps 6–9.** Define result and child types, ownership, async lifecycle and migration criteria. Prototype a DOM text update and a scene text update against the same API before expanding its surface.
