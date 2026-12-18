# Working with Rook

**English** · [Русский](best-practices.ru.md)

Choose a construct by what the code does and who owns its state. In a shop, the input draft
belongs to one form, the items belong to a cart instance, and context tells a summary which cart
to read. For formatting and naming, see the [Rook style guide](style-guide.md).

| Construct        | Use it when                                                            | Example                                            |
| ---------------- | ---------------------------------------------------------------------- | -------------------------------------------------- |
| Function `func`  | The operation needs inputs and a result or performs an ordinary action | Normalize a product name                           |
| Component `comp` | A piece of UI has its own purpose, inputs, or UI lifecycle             | A row that renders one item                        |
| Hook `hook`      | Reactive behavior or lifecycle code can be reused by its callers       | A draft and submit action for each form            |
| Store `store`    | Reactive state has its own update rules or lifetime                    | A cart model with validation and persistence       |
| Decorator `dec`  | A component declaration needs context, a wrapper, or a request guard   | Provide a cart to a subtree or guard a server page |

## Components and state ownership

- **Extract a component around a responsibility.** A list can own selection and ordering while
  a row renders one item and reports a click. A child can also have its own lifecycle, such as
  setting up and tearing down an editor. Keep a small, single-use fragment in its parent while its
  props would mainly mirror what is already in scope.
- **Keep state with the component that owns it.** Start with `state` in the browser component.
  If siblings need the same value, put it in their common parent and pass typed props and actions.
  Use `bind` for an explicitly shared editable value, such as `open` on a dialog. [Components](spec.md#components)
- **Preserve list identity across reloads.** Use `with key item.id` when you replace items with
  fresh objects and want each row to keep its DOM and local state. [Markup](spec.md#markup)

## Hooks, reactivity, and lifecycle

- **Extract a hook when reused behavior needs component state or lifecycle.** A validation
  calculation that only takes input can be a `func`. Form behavior with a draft and submission
  can live in a module-local `hook`. Each call has its own bindings. Call it at the top level
  of a component or another hook and pass its individual members to functions. [Hooks](spec.md#hooks)
- **Use `derived` for values computed from state or props.** A count or a validation message can
  be derived. Use `effect` to synchronize with an external system after changes, for example when
  saving a preference. Keep a branch that should react to state in the returned markup with
  `{if ...}`. A component’s early `return` chooses once at creation. [Components](spec.md#components)
- **Use `mount` for work that needs the DOM.** Focus a field, measure a node, or attach a DOM-backed
  subscription there. Register cleanup with `defer` beside the setup. Rook-managed markup removal
  runs the cleanup. If you remove nodes manually, arrange cleanup at that boundary. [Components](spec.md#components)

## Stores, decorators, and context

- **Give state its own store when it has update rules or a lifetime of its own.** A single cart
  panel can use a `SavedCart` that loads its data, updates it through `add` and `clear`, and saves
  it after changes. The panel displays the state and calls those methods. [Example with one consumer](../site/examples/store-local-storage.rk)
- **Choose where to create the store instance.** To keep data across panel remounts, create the
  store in a scope that outlives the panel and pass it in. Pass the same instance to consumers
  that should share data. Call `Cart()` separately for carts that should stay independent.
  [Stores and context](spec.md#stores-and-context)
- **Pass direct dependencies as props.** When several levels would merely forward the same
  instance, provide it with a decorator at the smallest common subtree. A reader resolves the
  closest provider. A wrapper accepting an arbitrary component value can use `needs` to declare
  its context requirement. [Context example](../site/examples/context-needs.rk)
- **Use decorators for behavior attached to a component declaration.** A wrapper around a result,
  context for descendants, and a server guard fit a decorator. A hook exposes behavior at a call
  site inside a component. When combining decorators, check their application order. Their bodies
  run from top to bottom and their wrappers apply from the bottom up. [Components](spec.md#components)

## Example: two forms, one cart

Each `CartForm` gets a separate `draft` from `useCartForm`. Both forms mutate the same `Cart`
through `add`. The summary reads that instance through `@cartScope` and reacts to `count`.
This example uses browser markup.

```go
store Cart() {
    state items string[] = []
    public derived count = items.length

    public func add(name string) bool {
        const item = name.trim()
        if item == '' {
            return false
        }
        items.push(item)
        return true
    }
}

hook useCartForm(cart Cart) {
    state draft = ''

    func add() {
        if cart.add(draft) {
            draft = ''
        }
    }

    return { draft, add }
}

comp CartForm(label string, cart Cart) {
    const form = useCartForm(cart)

    return <div>
        <label>{label} <input bind:value={form.draft} /></label>
        <button type="button" onClick={form.add()}>Add</button>
    </div>
}

dec cartScope(public cart Cart) {
}

comp CartSummary() {
    return <p>Items: {@cartScope.cart.count}</p>
}

@cartScope(cart)
comp CartPanel(cart Cart) {
    return <section>
        <CartForm label="First item" cart={cart} />
        <CartForm label="Second item" cart={cart} />
        <CartSummary />
    </section>
}

const cart = Cart()
document.body.append(<CartPanel cart={cart} />)
```

## One browser and API flow

Keep the boundary data separate from component state. Share `RoomSnapshot` between the browser and
server, decode an HTTP response with `decode<RoomSnapshot>`, keep only the form draft in a
component, and key a player or result list by its server id. If the component owns a timer, event
listener, or WebGL resource, set it up in `mount` and return cleanup through `defer`.

```go
interface Member {
    id string
    name string
}

interface RoomSnapshot {
    roomId string
    members Member[]
}

async func loadRoom(roomId string) RoomSnapshot {
    const response, fetchError = try await fetch(`/api/rooms/${roomId}`)
    if fetchError != null {
        throw fetchError
    }
    const snapshot, invalid = decode<RoomSnapshot>(await response.json())
    if invalid != null {
        throw invalid
    }
    return snapshot
}

comp RoomView(roomId string) {
    state snapshot ?RoomSnapshot = null
    state draft = ''
    state error = ''

    mount {
        async func load() {
            const loaded, loadError = try await loadRoom(roomId)
            if loadError != null {
                error = loadError.message
            } else {
                snapshot = loaded
            }
        }

        load()
        defer console.log(`leave room ${roomId}`)
    }

    return <main>
        {snapshot != null
            ? <ul>
                {for member in snapshot.members with key member.id {
                    <li>{member.name}</li>
                }}
            </ul>
            : <p>{error == '' ? 'Loading' : error}</p>}
        <input bind:value={draft} />
    </main>
}
```

This shape keeps JS at one boundary: `decode` verifies the server shape, `try` handles failures, and
the component contains only rendering and UI state. It can be bundled for browser or Bun with the
official plugin, which resolves Rook’s runtime imports for both targets.

The runnable cart example adds an HTTP server, shared protocol types, a form that keeps its draft
while it submits, and a request that is aborted when the cart closes. [Run the HTTP cart](../examples/http-cart/README.md)

## Server code and concurrent work

- **Scope request data to the request.** Pass it as props when it stays close to the entry point.
  Use a request-scoped decorator to expose it across the tree. A guard can return a response before
  the component starts. A server hook can reuse awaited work and register `defer` cleanup for the
  end of the component. Use `let` and `const` there. Server components are experimental in 1.x.
  [Server hooks](server.md#hooks-on-the-server) ·
  [Request context](server.md#request-context) · [Server decorators](server.md#decorators-on-the-server)
- **Use `await` for asynchronous I/O and `go` for work that benefits from a worker.** When a worker
  is appropriate, pass data it can receive and check the copying cost. Add a channel when tasks
  need to exchange values while running. A single result can come back with `await go`.
  [Concurrency](spec.md#5-concurrency)
- **Validate external data at the boundary.** Rook’s experimental `decode` can check inputs such
  as JSON. Handle its error before passing the value on as typed data. [Decode](spec.md#decode)
