# Cart with a Rook HTTP API

**English** · [Русский](README.ru.md)

The browser and server share `CartSnapshot` and `AddItem` in `protocol.rk`. The server accepts
`GET /api/cart` and `POST /api/cart`, validates the POST body, and returns a snapshot. The client
checks each response with `decode<CartSnapshot>` before updating the store. The form owns its
draft, product IDs keep the list rows stable across reloads, and closing the panel aborts its
request through `mount` and `defer`. The server keeps the cart in memory.

From a checkout, run `npm run build` at the repository root, then run these commands from this
directory. For a standalone copy of the directory, install the package with `bun add rooklang`
first.

```sh
bun build.mjs
bun dist/server.js
```

Open the address printed by the server. Add a product, reload the list, or close and reopen the cart.
`build.mjs` uses `rooklang/bun` to build the client for `browser` and the server for `bun`.

In a standalone copy, you can also check and compile the Rook sources directly with the CLI.

```sh
bunx rook check --markup client.rk cart-api.rk
bunx rook build --markup --out-dir cli-dist client.rk cart-api.rk
```
