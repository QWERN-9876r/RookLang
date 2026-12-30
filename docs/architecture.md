# Rook project architecture

**English** · [Русский](architecture.ru.md)

[rooklang 1.1.0 — goroutines, channels, select and measurements](concurrency-1.1.md)

This document describes Rook's modular compiler in one npm package, its surrounding tools and the
alternatives considered. The [1.x compatibility contract](spec.md#compatibility-in-1x) defines
the stable language and tooling APIs. The compiler and its runtime are distributed together.

## Current architecture

```mermaid
flowchart LR
    Node["CLI, Vite, Webpack, Bun, VS Code"] --> API["Node API and project host"]
    API --> Files[".rk modules, package settings, CSS, .d.ts"]
    API --> Core["compileModule and semantic services"]
    Web["Site, playground and Monaco"] --> Browser["Browser API and generated JS/DOM types"]
    Browser --> Core
    Core --> AST["Lexer and parser → AST"]
    AST --> Check["Checker"]
    Check --> Emit["JavaScript and declarations"]
    Emit --> Outputs["Main ES module, worker, maps, optional CSS and .d.ts"]
    Outputs -. "imports or embeds helpers" .-> Runtime["JavaScript runtime"]
    Outputs -. "browser development" .-> DevRuntime["Instrumented runtime"]
    DevTools["Chrome and Firefox DevTools"] -->|versioned inspection bridge| DevRuntime
    UI["Private @rooklang/ui workspace"] --> DevTools
    UI --> Web
```

### From a source file to execution

1. The entry point selects the target and supplies callbacks. The Node API reads package settings
   and wires in local Rook imports, CSS and TypeScript declarations. The browser API uses a
   generated graph of JS and DOM types. Both use the same type checker. The checker has built-in
   fallbacks for types that the library does not provide.
   [Node API](../src/index.ts) · [Browser API](../src/browser.ts) ·
   [Checker contracts](../src/compiler/checker/context.ts)
2. The lexer and parser produce an AST, comments and syntax diagnostics. The checker resolves
   types, checks statements and cross-thread operations, and returns diagnostics, exports and
   semantic data keyed by AST nodes. That data also powers completion and navigation. The lexer,
   parser, checker, emitter and TypeScript converter use chains of classes organized by language
   feature. Their base classes document layer ordering and declare cross-layer methods.
   [AST](../src/compiler/ast/) · [Parser](../src/compiler/parser/parser.ts) ·
   [Checker](../src/compiler/checker/checker.ts) · [Emitter base](../src/compiler/codegen/emitter.ts)
3. `compileModule` coordinates diagnostics, dependency discovery, declaration output and
   JavaScript emission. When `go` has worker targets, the compiler extracts a worker program
   and emits it separately with its own source map. The emitter also makes component-inlining
   decisions and preserves source comments. Markup has three modes: disabled, browser DOM and
   experimental server HTML.
   [Pipeline](../src/compiler/compile.ts) · [Worker extraction](../src/compiler/analysis/goroutines.ts) ·
   [JS emitter](../src/compiler/codegen/js.ts) · [Server design](server.md)
4. The integration decides how to consume the result. CLI build traverses project dependencies
   and prepares files for writing. CLI run uses compiled files in a temporary cache and a Node
   loader. Vite resolves virtual worker and CSS modules and passes source maps to the bundler.
   Vite and webpack emit TypeScript declarations in their build outputs. Bun has its own integration entry point.
   [Build](../src/project/build.ts) · [Run](../src/project/execution/run-file.ts) · [Vite](../src/vite.ts) ·
   [Webpack](../src/webpack.ts) · [Bun](../src/bun.ts)

### Distribution and applications

| Area             | Responsibility and entry points                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm package      | `rooklang` exposes the Node/compiler API, browser API, integrations and the `rook` executable. TypeScript builds into `dist/`. The plain JavaScript runtime ships from `src/runtime/`. [Package manifest](../package.json)                                                                                                                                                                                                   |
| Runtime          | Channels, workers, shared memory, structs, signals and DOM updates live in plain JS. Emitted code imports the `$$` helpers it uses or embeds their dependency closure from generated sources. The separate `rooklang/server` entry handles HTML and requests. [Runtime entry](../src/runtime/index.js) · [Runtime emission](../src/compiler/codegen/runtime.ts) · [Server entry](../src/runtime/server.js)                   |
| VS Code          | The extension starts the LSP. In a trusted workspace it prefers the installed compiler when available and fills missing editor methods from the bundled one. Monaco in the site uses the same TextMate grammar. [Compiler selection](../editors/vscode/src/compiler.mts) · [LSP](../editors/vscode/src/server.mts) · [Grammar](../editors/vscode/syntaxes/)                                                                  |
| Site             | Rook pages and examples, Monaco and an in-browser compiler. Vite builds the site, then Chrome prerenders per-language routes and examples. A separate Rook entry can serve the build over HTTP. [Vite config](../vite.config.ts) · [Playground](../site/src/sandbox.rk) · [Prerender](../scripts/prerender.ts) · [Server](../site/server/main.rk)                                                                            |
| Browser DevTools | The shared panel is written in Rook under `editors/chrome/`. One build script targets Chrome or Firefox with browser-specific manifests. The page and its workers generate inspection data. The panel reads versioned batches and replays them at the selected event. [Build](../scripts/build-web-extension.ts) · [Bridge](../editors/chrome/connection.rk) · [Replay](../editors/chrome/recording.rk)                      |
| Shared UI        | `@rooklang/ui` is a private npm workspace used by the site and the DevTools panel. [UI package](../packages/rook-ui/package.json)                                                                                                                                                                                                                                                                                            |
| CI and release   | The npm package, Pages deployment, VS Code package and browser extension archives have their own workflows. An npm release triggers the regular Pages deployment. The editor and browser extensions carry their own versions. [npm](../.github/workflows/publish.yml) · [Pages](../.github/workflows/pages.yml) · [VS Code](../.github/workflows/vscode.yml) · [Browser extensions](../.github/workflows/web-extensions.yml) |

### Boundaries worth enforcing

| Boundary                         | Evidence and consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser compiler → portable core | The browser compiler receives types and host data through callbacks. Tests constrain the browser dependency graph and check that its bundle excludes Node APIs and the TypeScript compiler. [Browser library](../src/browser-library/library.ts) · [Node declaration importer](../src/project/typescript/importer.ts)                                                                                                                                                                                                                                                                                                                                                                                             |
| Project host → semantic analysis | The Node facade creates a module loader for each compilation or editor request. Disk results are reused after validating transitive imports, including files that disappear or are resolved through a different alias. Lookup memoization is scoped to the request. Reference and rename requests use a separate snapshot of open documents. Vite and webpack emit declarations as build assets. [Module loader](../src/project/modules.ts) · [Build declarations](../src/integrations/build-declarations.ts)                                                                                                                                                                                                     |
| Checker → emitter                | The pipeline passes types, runtime type values and data-class information into the emitter. Worker extraction and component-inlining decisions have additional rules. Keeping the handoff explicit means a change in one phase has identifiable inputs and tests. [Checker result](../src/compiler/checker/context.ts) · [Emitter options](../src/compiler/codegen/options.ts)                                                                                                                                                                                                                                                                                                                                    |
| Production → development         | Vite selects profiling for browser development or an explicit development build. The standalone development server selects the same overlay, and the site has a development compiler adapter for the sandbox. The overlay has 13 file names in common with the regular runtime, including channels, workers and shared storage. This creates a maintenance cost for behavior changes. The specification requires zero profiler bytes in production, including worker and inline output. [Vite selection](../src/vite.ts) · [Standalone server](../src/project/development/server.ts) · [Overlay](../src/runtime/development/) · [Production acceptance](devtools-profiler.md#6-production-is-a-required-boundary) |
| Runtime → DevTools panel         | The runtime and panel share a version-1 protocol. Given their separate release paths, test representative runtime batches against replay and define how the panel handles an unsupported version. [Inspection producer](../src/runtime/development/inspection.js) · [Panel consumer](../editors/chrome/recording.rk)                                                                                                                                                                                                                                                                                                                                                                                              |

The static import graph also contains cycles in parts of the checker type implementation and
the channel and thread runtimes. This is a dependency observation. Tests should pin initialization
behavior before either group is moved across a package boundary.

## Architecture options

### A. Modular compiler within one npm package

Keep the current entry points. Define internal boundaries around syntax and AST, semantic analysis,
JavaScript emission, project access and integration. Node and browser adapters supply the existing
callbacks. The regular runtime, development runtime and panel meet at the emitted helper contract
and inspection protocol.

Start with import constraints for the portable graph and production artifacts. Then make the shared
semantic handoff explicit where `compileModule`, completion and navigation prepare the same data.
A project session is a separate step, justified by a concrete need for shared results and
invalidation. The current class chains remain suitable for feature-local changes.

#### Agreed file layout

The tree reflects the project layout. The public npm and CLI entry points live at the top
level of `src/`.

```text
src/
├── index.ts, browser.ts, cli.ts               # Node API, browser API, rook command
├── vite.ts, webpack.ts, bun.ts, bun-register.ts, prettier.ts
├── compiler/                                # portable compiler
│   ├── compile.ts                           # compileModule, result and options
│   ├── prepare-check.ts, emit-js.ts           # checker setup and JS artifact emission
│   ├── ast.ts, ast/, lexer/, parser/         # syntax model and parsing
│   ├── checker/, codegen/                   # existing layer chains
│   ├── analysis/                            # AST analyses shared by multiple phases
│   ├── declarations/                        # Rook's .d.ts emission
│   ├── css/, markup/
│   └── source.ts, diagnostics.ts, source-map.ts, runtime-module.ts
├── language-service/
│   ├── completion.ts, format.ts             # operations on source text
│   └── node/                                # navigation, references, signature help, auto-import
├── browser-library/                          # generated graph of JS and DOM types
├── project/                                  # Node project access
│   ├── compile.ts, compile-file.ts, build.ts
│   ├── config.ts, aliases.ts, modules.ts, project-modules.ts
│   ├── typescript/                           # .d.ts import and TypeScript type conversion
│   ├── execution/                            # .rk loader, execution and cache
│   ├── development/                          # dev server and development runtime loading
│   └── terminal-diagnostics.ts
├── integrations/                            # Vite, Webpack, Bun and Prettier implementations
├── cli/                                     # project creation and on-disk formatting
├── runtime/                                 # JS that compiled Rook executes
│   ├── index.js, flatbuffers.js, server.js
│   ├── development/
│   └── sources.ts                           # generated for runtime inlining
└── trace/                                   # CLI trace recording and diagnostics
```

| Previous layout                                                                                       | Current location                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/compile.ts`, AST, lexer, parser, checker and emitter                                             | `compiler/`. AST walking in `walk.ts` and `walk-types.ts` goes under `compiler/ast/`. Goroutine and struct snapshot analysis go under `compiler/analysis/`.                           |
| `declarations.ts`, `declaration-parts.ts`, `ts-types.ts`                                              | `compiler/declarations/`. This group emits `.d.ts` files. The provider in `project/typescript/` reads them.                                                                           |
| Package settings, import resolution, export cache, file discovery and build                           | `project/`. Preparation for `compile` moved from `index.ts` to `project/compile.ts`. The CLI file wrapper and plugins call it directly.                                               |
| `completion.ts`, `format.ts`, `navigation.ts`, `references.ts`, `signature-help.ts`, `auto-import.ts` | The first two go under `language-service/`. The rest go under `language-service/node/` because they use import resolution, file access or the TypeScript provider.                    |
| `loader.ts`, `run.ts`, `run-file.ts`, `run-cache.ts`, `development.ts`                                | Loader and execution code go under `project/execution/`. `development.ts` becomes two modules under `project/development/`: runtime loading for Vite and the HTTP server for the CLI. |
| Vite, Webpack, Bun and Prettier                                                                       | Implementations go under `integrations/`, with delegation from the existing npm entry points. The Webpack loader stays with the plugin implementation.                                |

The browser entry uses `compiler/`, the portable part of `language-service/` and
`browser-library/`. The project layer uses the compiler. `language-service/node/` uses the
compiler and project layer. Internal code imports the modules it needs directly. The public
facades depend on those modules. At the repository level, `site/` and `editors/` remain
applications, and `packages/rook-ui/` remains the private shared UI workspace.

Vite, Webpack, Bun and the CLI resolve their loaders relative to implementation modules.
The regular and development runtimes ship as JavaScript. The generated `sources.ts` supplies code
for runtime inlining. [npm exports](../package.json) ·
[Inline runtime generator](../scripts/runtime-sources.ts) · [Package test](../tests/package.test.ts)

#### Internal compiler stages

`compileModule` coordinates a single module. It orders the calls, returns early on diagnostics
and assembles `CompileResult`. Node and browser adapters supply import resolution, library types
and CSS access. The setup and analysis stages consume those callbacks, keeping file system access
and the TypeScript compiler outside the core.
[Current pipeline](../src/compiler/compile.ts#L83) · [Library interface](../src/compiler/checker/context.ts#L33)

```mermaid
flowchart LR
    P["lexer and parser"] -->|"ParseResult: AST, tokens, comments"| Prep["prepareCheck"]
    Prep -->|"CSS and CheckOptions"| C["checker"]
    P -->|"AST"| C
    P -->|"AST nodes and positions"| J["emit-js"]
    C -->|"types, exports and emission data"| J
    Prep -. "without type checking" .-> J
    C -->|"types and declarations"| D["declarations"]
    J -->|"worker plan and generator inputs"| G["codegen"]
    G --> R["Assemble main JS, worker, maps and CSS"]
    D --> T[".d.ts"]
```

| Area                        | Contract and responsibility                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lexer/`, `parser/`, `ast/` | `parse` returns the existing `ParseResult` with the AST, tokens, comments and diagnostic spans. Preserve the existing hook transformation before checking. The formatter can ask for the original hook nodes. [Parser](../src/compiler/parser/parser.ts#L31)                                                                                                                                    |
| `prepare-check.ts`          | The existing `prepareCheck` connects the type library, imported exports and CSS modules to `CheckOptions`. This includes reading CSS through a callback and making the set of CSS classes available as a typed import. Editor services can call this stage too. [Checker setup](../src/compiler/prepare-check.ts#L12)                                                                           |
| `checker/`                  | `CheckResult` contains diagnostics, exports, expression types, information for `make(T)` and `decode<T>`, data classes and editor results. The checker owns language rules and the semantic data of the current pass. [Check result](../src/compiler/checker/context.ts#L73)                                                                                                                    |
| `analysis/`                 | This area holds AST operations used by multiple phases. Examples include finding reachable declarations for `go` and assembling the worker AST. Capture and snapshot information comes from checking. In `--no-check` mode, the existing syntax-based capture analysis still applies and typed snapshot information is absent. [Worker extraction](../src/compiler/analysis/goroutines.ts#L209) |
| `emit-js.ts`, `codegen/`    | `emit-js.ts` prepares the main and worker inputs, supplies the relevant comments for each and assembles the outputs with their maps. The existing `generateJs` prints JS, selects runtime helpers and uses trial emission to decide which components to inline. [Emitter options](../src/compiler/codegen/options.ts#L15) · [JS generation](../src/compiler/codegen/js.ts#L24)                  |
| `declarations/`             | Prints `.d.ts` from the AST and checked declarations. Declaration-only emission returns before preparing JS emission. [Declaration emitter](../src/compiler/declarations/declarations.ts#L19)                                                                                                                                                                                                   |

Boundaries follow the results of each stage. The lexer, parser, checker and emitter keep their
existing class chains and the 400-line limit. A language feature changes the relevant stages.
Common logic belongs in `analysis/` when several phases need it. Type maps rely on AST node
identity. A transformation that copies nodes must preserve the relevant original nodes or
explicitly carry the correspondence forward so that types and source locations remain available.
[Node copying](../src/compiler/analysis/decorator-copy.ts#L11)

**Example with `go`.** The checker verifies arguments and results passed across threads and
identifies captures and struct snapshots. Analysis uses the same information to find the target
functions, imports and reachable worker declarations. The main and worker emitters use consistent
target and capture information. Each checker invocation owns the capture and snapshot maps
and returns them in `CheckResult.goroutineFacts`. Target names and numbering are computed once
per module and used by both emitters. In `--no-check` mode, captures still come from syntax
analysis. [Goroutine facts](../src/compiler/checker/context.ts#L74) ·
[Worker targets](../src/compiler/analysis/goroutines.ts#L43)

**Compile-time extensions.** The checker resolves `comptime dec` imports and checks the decorator bodies. The evaluator registers markup schemas before the final type check. The compiler checks expanded quotes in their destination scope. The generator uses the selected operations and the same dependency analysis as ordinary components. For implicit DOM, it evaluates the embedded `rook-dom` source once per compiler instance. [Extension checking](../src/compiler/checker/extensions.ts) · [Default DOM](../src/compiler/markup/default-dom.ts) · [Guide](comptime.md)

**Example with components.** The parser builds the markup AST. The checker resolves the tag,
props and result type for DOM or server HTML. The emitter produces the output for that mode.
It also owns inlining decisions, which depend on the actual size of the generated JS.
[Component checking](../src/compiler/checker/components.ts#L102) ·
[Server component emission](../src/compiler/codegen/server-components.ts#L31)

Output modes share the pipeline. `emit: false` returns diagnostics and dependencies.
`emit: 'declarations'` emits only checked declarations. Full compilation is covered by main and
worker snapshots, source maps, DOM and server HTML. Repository tests enforce the browser import
boundary and the regular runtime boundary. Vite compares production artifacts with profiling
enabled and disabled, with minification and tree shaking both disabled.
[CLI](../tests/cli.test.ts#L336) · [Goroutines](../tests/goroutines.test.ts) ·
[Struct snapshots](../tests/struct-snapshots.test.ts) · [Maps](../tests/source-maps.test.ts) ·
[Module boundaries](../tests/repository.test.ts) · [Vite](../tests/vite.test.ts)

### B. Private workspaces behind the public package

Move the portable compiler and runtime into private workspaces. Keep a single publishable
`rooklang` facade that bundles or copies private build outputs. The CLI, adapters and type
resolvers depend on workspace entry points. The site and extensions consume the integration or
editor APIs. The existing `@rooklang/ui` workspace already uses this pattern for a shared asset.

First prove that an installed npm tarball can compile a project and load its runtime, including
workers, CSS and declaration resolution. Keep compiler and runtime release versions coupled and
check the built artifacts in a clean fixture that has no workspace symlinks. This option is useful
when internal dependencies, builds or ownership actually need package enforcement.

### C. A typed lowering stage for selected features

Add a typed intermediate representation for one feature, initially a candidate such as a
goroutine launch. Semantic analysis decides what can cross a thread boundary. Lowering records
the resolved target, arguments, source location and copy/transfer decisions. The JavaScript emitter
prints those operations, and development emission adds location metadata and instrumentation.
Keep main and worker output as readable ESM throughout the pilot.

Prototype one complete path before extending the representation to shared state or markup.
Compare output, source maps, runtime behavior and compilation time. This option makes sense
when the same transformation must serve multiple emission modes, or when profiling or optimization
has a measured reason to operate before JS printing.

| Option | Addresses                                                               | Change cost                                      | Main regression risk                                                                     |
| ------ | ----------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| A      | Internal dependency direction, platform boundaries and project services | Low to medium, incremental                       | Moving a utility pulls Node into the browser or a development dependency into production |
| B      | Isolation of dependencies and ownership across products                 | Medium to high                                   | Package resolution works in the workspace but fails from the installed tarball           |
| C      | Repeated transformations and semantic decisions in emission             | High for broad adoption, bounded for one feature | Changes in evaluation order, worker behavior, readable output or source maps             |

## Future development

The Node type provider tracks its TypeScript configuration, loaded declarations and unresolved
file lookups. Each check validates those inputs once per TypeScript project. A change discards
its program and converted type cache. Cached Rook exports also record the provider revision so
re-exports pick up the change. [Type provider](../src/project/typescript/importer.ts) ·
[Module loader](../src/project/modules.ts) · [Reload tests](../tests/typescript-refresh.test.ts)

Webpack and `rook run --watch` consume the compiler's recorded type-checking inputs. The list
includes versions observed during compilation and missing paths in the package or in existing
shared directories reached by imports or `extends`. Reporting also
runs on compile errors, so a change to an input can recover a failing watch run.
[Webpack loader](../src/integrations/webpack-loader.ts) · [Run cache](../src/project/execution/run-cache.ts)

Revisit B when a private package boundary has a concrete build or ownership benefit. Pilot C
if repeated code generation or a second emission path justifies an intermediate stage.

Suggested acceptance gates are the
[1.x contracts](spec.md#compatibility-in-1x), good diagnostic locations and readable JS, and
passing compiler, runtime, browser and package integration tests. Useful baselines are
[output snapshots](../tests/output.test.ts), [Vite modes](../tests/vite.test.ts),
[browser types](../tests/browser-library.test.ts), [LSP integration](../tests/vscode-lsp.test.ts),
[profiler replay](../tests/inspection.test.ts) and [benchmarks](../bench/README.md).
