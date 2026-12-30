# Rook

**English** · [Русский](README.ru.md)

[rooklang 1.2.0 — Compile-time evaluation and custom decorators](CHANGELOG.md#120)

[rooklang 1.1.1 — imports, re-exports and completion](CHANGELOG.md#111)

[rooklang 1.1.0 — goroutines, channels, select and measurements](docs/concurrency-1.1.md)

A language with the semantics of JavaScript, its own syntax, goroutines on real threads and static
types. It compiles to readable JavaScript with a small runtime library for channels, goroutines
and markup (WebAssembly is planned).

```go
async func square(jobs <-chan number, results chan<- number) {
    for n in jobs {
        results <- n * n
    }
}

const jobs = chan<number>(10)
const results = chan<number>()
go square(jobs, results)            // another thread, at once with the rest
go square(jobs, results)

for let n = 1; n <= 4; n++ {
    jobs <- n
}
close(jobs)
for let i = 0; i < 4; i++ {
    console.log(<-results)
}
close(results)
```

- **Goroutines and channels.** `go f(x)` runs a function as a goroutine, on another processor, and
  channels, `select`, `after`, `tick` and `cancel` work as in Go, and signals and `AbortSignal`
  are channels too, `signal("SIGTERM")` and `done(request.signal)`; `go for i, v in pixels { ... }`
  splits an array among the processors. The compiler checks that what goes to another thread can be
  copied there, and warns of a channel that is never closed; an instance of a `data class` goes
  with its class and methods.
- **Shared structures.** Pass a named `struct` to `go` and goroutines update the same typed
  data. The caller sees changes through its original reference. Use `rwMutex` to keep
  related writes and reads consistent. [Try the import progress demo](https://rooklang.tech/examples/shared-progress/).
- **Topics between tabs.** `topic<CartEvent>("cart")` passes values between the tabs of a site
  over a `BroadcastChannel`: `cart <- e` sends and waits for nobody, `for e in cart` receives what
  the other tabs send. `Channel` and `Topic` have what channels and topics compile to, by name, and
  their closed zero values, `Channel.EMPTY` and `Topic.EMPTY`.
- **Rook syntax.** `func`, the type after the name, several results, errors as a second value
  (`try JSON.parse(text)` makes what JS throws one), `defer`, a single `for` loop:

  ```go
  func divide(a, b number) (number, error) {
      if b == 0 {
          return 0, error("division by zero")
      }
      return a / b, null
  }
  ```

- **Static types with null safety.** A `?User` cannot be used without a check,
  `decode<User>(body)` checks JSON from outside against the type when the program runs, and
  `make(User)` is the value of the type, which the compiler computes: no type is left in the JS.
- **JavaScript inside.** The same values, classes and modules, any JS library; markup creates real
  DOM elements, and components are compiled away.

[Compile-time programming](docs/comptime.md) covers `comptime func`, blocks, typed `quote` and `comptime dec`. Browser components use `@dom` automatically. The [PixiJS example](examples/pixi.rk) uses `@pixijs` and `Canvas`. Run it with `npm run pixi:dev`.

The guide with examples and a playground: <https://rooklang.tech/>.
[Language reference](https://rooklang.tech/reference/).
Specification: [docs/spec.md](docs/spec.md), [browser component design](docs/spec.md#components),
[structures and shared memory](docs/spec.md#shared-structures-in-goroutines),
and a [sample program](examples/hello.rk).
Rook 1.0.0 is released. The [roadmap](docs/roadmap.md) records its milestones; the
[changelog](CHANGELOG.md) lists changes in each version.

See the [1.x compatibility contract](docs/spec.md#compatibility-in-1x) and
[how to upgrade from 0.8.0](CHANGELOG.md#upgrading-from-080).

## Installation

Rook needs Node.js ≥ 24 or [Bun](#bun).

```sh
npm install rooklang
npx rook init my-app                 # scaffold a Vite, Vitest and VS Code project
npx rook fmt src                     # format Rook sources
npx rook fmt --check src             # check formatting in CI
npx rook build app.rk                # app.js next to the source
npx rook build src --out-dir dist       # every module of a folder
npx rook check src                    # check a directory and its imports for CI
npx rook run app.rk                  # compile and run
npx rook run --watch app.rk          # and again when a file of it changes
```

To start in an empty directory, run `npx --package rooklang rook init` there. When using
`npm run rook -- init` from a subdirectory of this repository, the target is that subdirectory.
In the generated project, run `npm install`, then `npm run dev` or `npm run build` for a Vite
production build in `dist/`.

Prettier can format `.rk` files with the Rook parser. Install Prettier in the project:

```sh
npm install --save-dev prettier
```

Then add the plugin to its config:

```json
{ "plugins": ["rooklang/prettier"] }
```

Then run `npx prettier --write "src/**/*.rk"`. The plugin follows the package's markup setting and
Prettier's indentation and quote options.

The compiled code imports what channels, goroutines and markup need from `rooklang/runtime`, so
the package is a dependency of the project, not only of its build.

The compiler uses TypeScript's declarations for the standard library and DOM by default.

From code, the compiler is `import { compile } from 'rooklang'`. The package also has the
[Vite](#vite) plugin, `rooklang/vite`, the [Bun](#bun) plugin, `rooklang/bun`, and
`rooklang/browser`, the compiler without the
TypeScript compiler for running in a browser, as in the site's playground: there imports are not
type checked.

## Development

Node.js ≥ 24 (`nvm use`). The compiler is written in TypeScript, and Node runs the `.ts` files
directly, so development needs no build step: the commands below run the compiler from `src/`.
`dist/` is built only for the npm package.

`npm install` also installs a pre-commit hook that formats the staged files: ESLint adds the blank
lines between statements that Prettier keeps but never adds, then Prettier formats. Only the
staged version is formatted, so edits that are not staged stay out of the commit.

## Commands

| Command                           | What it does                                            |
| --------------------------------- | ------------------------------------------------------- |
| `npm run rook -- build file.rk`   | Compile to `file.js`, with the `.rk` modules it imports |
| `npm run rook -- run file.rk`     | Compile and run                                         |
| `npm run rook -- tokens file.rk`  | Show the lexer's tokens                                 |
| `npm run rook -- ast file.rk`     | Show the syntax tree                                    |
| `npm test` / `npm run test:watch` | Tests (Vitest)                                          |
| `npm run typecheck`               | Type check                                              |
| `npm run lint` / `npm run format` | ESLint / Prettier with the blank lines from ESLint      |
| `npm run check`                   | All at once: types, lint, format, tests                 |
| `npm run build`                   | Build the npm package to `dist/`                        |
| `npm run vscode:install`          | Build and install the VS Code extension                 |
| `npm run vscode:package`          | Pack the VS Code extension into `rooklang.vsix`         |

Options of `build`: `--out-dir dir` writes the `.js` and `.d.ts` files to a separate folder, `--stdout` prints
the JS of one file, `--no-check` skips type checking, `--no-source-map` writes no source maps
(`app.js.map`, by default next to each `.js`). `--markup` and `--no-markup` turn markup and
components on or off for all files (with `run` too); by default they are off, and a package turns
them on in its `package.json`: `"rook": { "markup": true }`. `run --watch` stops the program
with `SIGTERM` and runs it again when a Rook file, CSS module, or an input to type checking changes.
Type-checking inputs include declarations and `tsconfig.json` files, including inherited configs.
Shared declaration and config files can live outside the package in a monorepo. Watch mode
picks up their removal and recreation.

## Releases

A release is a new version in `package.json` on `main`. Use `npm version <version> --no-git-tag-version`
to update the manifest and lockfile, then open a pull request. The [release checks](.github/workflows/release-check.yml)
run the test suite, build the site and VSIX, install the npm tarball in a fresh project and run the
browser benchmarks.

On a push to `main`, [Publish](.github/workflows/publish.yml) repeats the release checks on the
commit it will publish. If the version is new, it publishes the package to npm, tags the commit
and dispatches a site build for that same commit.

## VS Code

[editors/vscode/](editors/vscode/) has an extension for `.rk` files: highlighting of code, types
and markup, errors as you type and completion of names, members, types, tags and attributes, from a
language server with the compiler. It is "Rook Language" in the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Qwern9876r.rooklang) and on [Open VSX](https://open-vsx.org/extension/Qwern9876r/rooklang).
`npm run vscode:install` builds it from the source and installs it with `code`; how to work on it
is in [editors/vscode/DEVELOPMENT.md](editors/vscode/DEVELOPMENT.md).

A release of the extension is a new `version` in `editors/vscode/package.json` on `main`: the
workflow [.github/workflows/vscode.yml](.github/workflows/vscode.yml) sees that a store does not
have this version yet, runs the release checks, publishes the extension to the Marketplace and Open VSX
and tags the commit `vscode-v0.1.1`. The setup of the stores is in
[editors/vscode/DEVELOPMENT.md](editors/vscode/DEVELOPMENT.md#publishing).

## Documentation site

[site/](site/) holds the English and Russian editions of the Rook site. The guide has independent
chapters with runnable examples. The Examples page shows complete programs, and the playground is
a small IDE. The full reference is generated as static HTML and Markdown from [docs/](docs/).

For automated clients, fetch `/llms.txt` or `/ru/llms.txt` to find chapters. Use
`/llms-full.txt` or `/ru/llms-full.txt` to download the full reference. Each reference
chapter also has an `index.md` next to its HTML.

- [site/src/en/](site/src/en/) and [site/src/ru/](site/src/ru/): the entry module of each page
  (`home.rk`, `docs.rk`, `playground.rk`), the texts (`strings.rk`, `home-strings.rk`) and the
  sections of the guide, listed in `guide.rk`;
- [site/src/home/](site/src/home/), [site/src/docs/](site/src/docs/) and
  [site/src/playground/](site/src/playground/): the three pages; the guide shows one section at a
  time, at a path such as `docs/goroutines/`, and has a search; [site/src/layout/](site/src/layout/):
  the bar at the top and the footer;
- [packages/rook-ui/](packages/rook-ui/): RookUI, the kit of components and the dark theme that the pages use;
- [site/examples/](site/examples/) and [site/examples/ru/](site/examples/ru/): the examples; tests
  check that they all compile and that each has a translation;
- [site/src/i18n.rk](site/src/i18n.rk): the language of the page and the texts around the
  guide;
- [site/src/example.rk](site/src/example.rk) and [site/src/sandbox.rk](site/src/sandbox.rk): the
  example with tabs, and compiling and running code in the page;
- [site/src/highlight.rk](site/src/highlight.rk): code highlighting with the compiler's lexer;
- [site/src/editor/](site/src/editor/): the editor of the playground, the one of VS Code (Monaco)
  with the grammar of the VS Code extension, the compiler's errors under the code and its
  completion; TypeScript for the browser, checked with [site/tsconfig.json](site/tsconfig.json);
- [site/server/main.rk](site/server/main.rk): a static server written with components of the server, with a log through a decorator.

Vite builds the site ([vite.config.ts](vite.config.ts)): the plugin [src/integrations/vite.ts](src/integrations/vite.ts)
compiles `.rk` modules with type checking, the playground's compiler comes straight from
[src/browser.ts](src/browser.ts), and the code of the examples gets into the bundle from the
`virtual:examples/en` and `virtual:examples/ru` modules. The compiler is a chunk of its own,
loaded by [site/src/compiler.ts](site/src/compiler.ts) on the first run, when a JavaScript tab is
opened and in the playground: the pages themselves need only the lexer, for highlighting. The
editor of the playground, some 3.5 MB, is loaded by the playground only; until it is, and on touch
screens, the playground has a text area of its own. The fonts, Geist and Geist Mono, come with the
site from npm ([site/src/fonts.css](site/src/fonts.css)).

```sh
npm run site:dev    # the Vite dev server: changes show up right away
npm run site        # builds the site to site/dist and runs site/server/main.rk at http://localhost:3000
```

## Vite

The plugin `rooklang/vite` ([src/integrations/vite.ts](src/integrations/vite.ts)) adds Rook to any Vite project:

```ts
import { defineConfig } from 'vite'
import { rook } from 'rooklang/vite'

export default defineConfig({ plugins: [rook()] })
```

Then `.rk` files can be imported from JS, TS and other `.rk` modules. Type errors stop the
build, and in development they show up over the page. Markup and components are off by default,
so `.rk` modules fit a React, Svelte or Vue app as they are; turn them on with
`"rook": { "markup": true }` in `package.json`, or `rook({ markup: true })`.

`vite build` emits `src/app.d.rk.ts` under `build.outDir` for `src/app.rk`. For TypeScript imports
from `src`, enable `allowArbitraryExtensions` and set `rootDirs` to `["src", "dist/src"]` when
using the default output directory. `rook init` includes those settings.
Use `rook({ declarations: false })` to disable declaration output.

Record a session in Chrome DevTools Performance with **Show custom tracks** enabled to see
the **Rook** track group. It shows each goroutine's queue time, worker execution, and any fallback
to the owning thread when shared memory is unavailable. Select an entry to see its source
location and outcome. Vite enables the development runtime on its dev server and in builds
using `vite build --mode development`. Use `rook({ profile: false })` to disable it.

The [Rook DevTools extension](editors/chrome/README.md) records shared memory, goroutines,
channels and mutexes in its own Chrome panel. Use a Vite development app or serve a browser
entry point with `rook dev app.rk`. Build the extension with `npm run chrome:build`.

## Webpack

The `rooklang/webpack` plugin adds `.rk` modules to a webpack 5 build:

```js
import { rook } from 'rooklang/webpack'

export default {
  entry: './src/main.rk',
  plugins: [rook()],
}
```

The plugin checks types and emits `.d.rk.ts` declarations in `output.path`, preserving source
paths relative to the webpack context. Disable type checking with `rook({ typeCheck: false })`
or declaration output with `rook({ declarations: false })`. Markup and components follow
the nearest `package.json`, or can be enabled for every file with `rook({ markup: true })`.
Goroutines are bundled as worker chunks. Component styles are applied by the Rook runtime rather
than extracted into a CSS asset.

In watch mode, webpack rebuilds when a declaration or TypeScript configuration used to check
a Rook module changes, including shared files outside the package. It continues tracking those
inputs after a type error or file removal.

### Tests

Vitest runs tests written in Rook through the `rooklang/vite` plugin. The `rook init`
template discovers `.test.rk` and `.spec.rk` files and includes a counter test.
In an existing project, add the Rook pattern to the default Vitest patterns.

```ts
// vite.config.ts or vitest.config.ts
import { defaultInclude, defineConfig } from 'vitest/config'
import { rook } from 'rooklang/vite'

export default defineConfig({
  plugins: [rook()],
  test: { include: [...defaultInclude, '**/*.{test,spec}.rk'] },
})
```

```go
// math.test.rk
import { expect, it } from "vitest"
import { add } from "./math.rk"

it("adds", () => {
    expect(add(1, 2)).toBe(3)
})
```

Goroutines in tests run in Node worker threads, which load `.rk` modules using the `rook run` loader.

## Bun

Rook works in Bun too: `bun add rooklang`, then `bunx rook build app.rk` or `bunx rook run
app.rk`. Under the runtime of Bun, `bun --bun rook run app.rk`, the program runs in Bun.

To let Bun load `.rk` modules itself, preload the plugin `rooklang/bun` in `bunfig.toml`:

```toml
preload = ["rooklang/bun/register"]

[test]
preload = ["rooklang/bun/register"]
```

Then `bun app.rk` runs a module, TypeScript imports `.rk` modules, `bun --watch` and `bun --hot`
follow them, and `bun test` runs tests of them; goroutines work there too. The plugin itself is
`import { rook } from 'rooklang/bun'`, for `Bun.plugin(rook())` or `Bun.build({ plugins: [rook()] })`;
a bundle of `Bun.build` cannot have the workers of `go` yet, so build those with `rook build` or
Vite.

```ts
// math.test.ts
import { expect, test } from 'bun:test'
import { add } from './math.rk'

test('adds', () => expect(add(1, 2)).toBe(3))
```

## Conventions

- Imports are written with the `.ts` extension (`import { x } from './lexer.ts'`).
- Only erasable TS syntax: instead of `enum`, unions of strings or `as const` objects.
- Text for people is written in English first (README, docs, the site, examples, comments); the
  Russian versions are next to it: `README.ru.md`, `docs/*.ru.md`, `site/examples/ru/`.
