# Rook project architecture

**English** · [Русский](architecture.ru.md)

This review covers the project code at `5fd2ae0`, including the browser profiler and the shared
UI workspace. The options below are proposals. The
[1.x compatibility contract](spec.md#compatibility-in-1x) defines the stable language and tooling
APIs. The compiler and its runtime are distributed together.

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
   [Checker contracts](../src/checker/context.ts)
2. The lexer and parser produce an AST, comments and syntax diagnostics. The checker resolves
   types, checks statements and cross-thread operations, and returns diagnostics, exports and
   semantic data keyed by AST nodes. That data also powers completion and navigation. The lexer,
   parser, checker, emitter and TypeScript converter use chains of classes organized by language
   feature. Their base classes document layer ordering and declare cross-layer methods.
   [AST](../src/ast/) · [Parser](../src/parser/parser.ts) ·
   [Checker](../src/checker/checker.ts) · [Emitter base](../src/codegen/emitter.ts)
3. `compileModule` coordinates diagnostics, dependency discovery, declaration output and
   JavaScript emission. When `go` has worker targets, the compiler extracts a worker program
   and emits it separately with its own source map. The emitter also makes component-inlining
   decisions and preserves source comments. Markup has three modes: disabled, browser DOM and
   experimental server HTML.
   [Pipeline](../src/compile.ts) · [Worker extraction](../src/goroutines.ts) ·
   [JS emitter](../src/codegen/js.ts) · [Server design](server.md)
4. The integration decides how to consume the result. CLI build traverses project dependencies
   and prepares files for writing. CLI run uses compiled files in a temporary cache and a Node
   loader. Vite resolves virtual worker and CSS modules, emits TypeScript sidecars and passes
   source maps to the bundler. Webpack and Bun have their own integration entry points.
   [Build](../src/build.ts) · [Run](../src/run-file.ts) · [Vite](../src/vite.ts) ·
   [Webpack](../src/webpack.ts) · [Bun](../src/bun.ts)

### Distribution and applications

| Area             | Responsibility and entry points                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm package      | `rooklang` exposes the Node/compiler API, browser API, integrations and the `rook` executable. TypeScript builds into `dist/`. The plain JavaScript runtime ships from `src/runtime/`. [Package manifest](../package.json)                                                                                                                                                                                                   |
| Runtime          | Channels, workers, shared memory, structs, signals and DOM updates live in plain JS. Emitted code imports the `$$` helpers it uses or embeds their dependency closure from generated sources. The separate `rooklang/server` entry handles HTML and requests. [Runtime entry](../src/runtime/index.js) · [Runtime emission](../src/codegen/runtime.ts) · [Server entry](../src/runtime/server.js)                            |
| VS Code          | The extension starts the LSP. In a trusted workspace it prefers the installed compiler when available and fills missing editor methods from the bundled one. Monaco in the site uses the same TextMate grammar. [Compiler selection](../editors/vscode/src/compiler.mts) · [LSP](../editors/vscode/src/server.mts) · [Grammar](../editors/vscode/syntaxes/)                                                                  |
| Site             | Rook pages and examples, Monaco and an in-browser compiler. Vite builds the site, then Chrome prerenders per-language routes and examples. A separate Rook entry can serve the build over HTTP. [Vite config](../vite.config.ts) · [Playground](../site/src/sandbox.rk) · [Prerender](../scripts/prerender.ts) · [Server](../site/server/main.rk)                                                                            |
| Browser DevTools | The shared panel is written in Rook under `editors/chrome/`. One build script targets Chrome or Firefox with browser-specific manifests. The page and its workers generate inspection data. The panel reads versioned batches and replays them at the selected event. [Build](../scripts/build-web-extension.ts) · [Bridge](../editors/chrome/connection.rk) · [Replay](../editors/chrome/recording.rk)                      |
| Shared UI        | `@rooklang/ui` is a private npm workspace used by the site and the DevTools panel. [UI package](../packages/rook-ui/package.json)                                                                                                                                                                                                                                                                                            |
| CI and release   | The npm package, Pages deployment, VS Code package and browser extension archives have their own workflows. An npm release triggers the regular Pages deployment. The editor and browser extensions carry their own versions. [npm](../.github/workflows/publish.yml) · [Pages](../.github/workflows/pages.yml) · [VS Code](../.github/workflows/vscode.yml) · [Browser extensions](../.github/workflows/web-extensions.yml) |

### Boundaries worth enforcing

| Boundary                         | Evidence and consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser compiler → portable core | Following static value imports and re-exports from `src/browser.ts` found 217 reachable source files, with no Node built-ins or `src/typescript/` files in that graph. Preserve the existing callback boundary and check the browser bundle for new Node dependencies. [Browser library](../src/browser-library/library.ts) · [Node declaration importer](../src/typescript/importer.ts)                                                                                                                                                                                                                                                                                                           |
| Project host → semantic analysis | The Node facade constructs per-file services. Rook imports have a disk cache and an editor-document loader. Vite clears disk export results when refreshing sidecars. If callers need a shared project session, specify snapshot ownership and invalidation for transitive imports first. [Module loader](../src/modules.ts) · [Sidecars](../src/vite-declarations.ts)                                                                                                                                                                                                                                                                                                                             |
| Checker → emitter                | The pipeline passes types, runtime type values and data-class information into the emitter. Worker extraction and component-inlining decisions have additional rules. Keeping the handoff explicit means a change in one phase has identifiable inputs and tests. [Checker result](../src/checker/context.ts) · [Emitter options](../src/codegen/options.ts)                                                                                                                                                                                                                                                                                                                                       |
| Production → development         | Vite selects profiling for browser development or an explicit development build. The standalone development server selects the same overlay, and the site has a development compiler adapter for the sandbox. The overlay has 13 file names in common with the regular runtime, including channels, workers and shared storage. This creates a maintenance cost for behavior changes. The specification requires zero profiler bytes in production, including worker and inline output. [Vite selection](../src/vite.ts) · [Standalone server](../src/development.ts) · [Overlay](../src/runtime/development/) · [Production acceptance](devtools-profiler.md#6-production-is-a-required-boundary) |
| Runtime → DevTools panel         | The runtime and panel share a version-1 protocol. Given their separate release paths, test representative runtime batches against replay and define how the panel handles an unsupported version. [Inspection producer](../src/runtime/development/inspection.js) · [Panel consumer](../editors/chrome/recording.rk)                                                                                                                                                                                                                                                                                                                                                                               |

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

## Recommended sequence

1. **Adopt A.** Record allowed dependencies from the browser entry, Node host and production
   runtime. Cover the public entry points and the four relevant outputs: normal JS, worker JS,
   inline JS and the profiler-enabled development variant.
2. Agree on compiler-to-runtime and runtime-to-panel contracts. Exercise goroutines, channels and
   shared memory under regular and development execution. Compare production artifacts against a
   control with profiling disabled, with minification and tree shaking disabled as well.
3. Consolidate semantic preparation where a real caller benefits. Use an imported `.rk` file and
   an unsaved editor buffer to test invalidation if a project session is introduced.
4. Revisit B when a private package boundary has a concrete build or ownership benefit. Pilot C
   if repeated code generation or a second emission path justifies an intermediate stage.

Suggested acceptance gates are the
[1.x contracts](spec.md#compatibility-in-1x), good diagnostic locations and readable JS, and
passing compiler, runtime, browser and package integration tests. Useful baselines are
[output snapshots](../tests/output.test.ts), [Vite modes](../tests/vite.test.ts),
[browser types](../tests/browser-library.test.ts), [LSP integration](../tests/vscode-lsp.test.ts),
[profiler replay](../tests/inspection.test.ts) and [benchmarks](../bench/README.md).
