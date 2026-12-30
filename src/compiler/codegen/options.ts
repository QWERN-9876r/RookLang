import type { Balance } from '../analysis/balance.ts'
import type { RingPlan } from '../analysis/channel-rings.ts'
import type { ComputeEntry } from '../analysis/worker-plan.ts'
import type { Goroutine, GoroutineFacts } from '../analysis/goroutines.ts'
import type * as ast from '../ast.ts'
import type { TypeValues } from '../checker/type-values.ts'
import type { Type } from '../checker/types.ts'
import type { DecoratorSource } from '../analysis/decorators.ts'
import type { InlinePackage } from '../analysis/inline-packages.ts'
import type { snapshotGoroutines } from '../analysis/struct-snapshots.ts'
import type { StyleModule } from '../css/style-modules.ts'
import type { ImportedComponent } from './imported.ts'
import type { RuntimeMode } from './runtime.ts'
import type { CommentAnchors } from './comments.ts'

// What the generator of a module is given: its source, the types of the checker, and what it
// takes of other modules.

export interface JsOptions {
  balance?: Balance | undefined
  rings?: WeakMap<ast.Node, RingPlan>
  /** The Rook source, used to keep the blank lines between statements. */
  source: string
  markupExports?: Map<string, string>
  /** Records the generated lines next to which source comments can go. */
  commentAnchors?: CommentAnchors
  /** Replace `.rk` with `.js` in relative import paths, for output written next to the sources. */
  rewriteImports: boolean
  /** Types from the checker, when it ran; without them the generated code is more general. */
  types?: WeakMap<ast.Expression, Type> | undefined
  /** What make(T) and decode<T> of generic functions are, from the checker. */
  typeValues?: TypeValues | undefined
  /** Decorators imported from other modules, by name: their code is inlined here. */
  decorators?: ReadonlyMap<string, ImportedDecorator> | undefined
  /** Components imported from other modules, by name: called, or inlined when they are small. */
  components?: ReadonlyMap<string, ImportedComponent> | undefined
  /** Report generation choices once the inlining pass has settled. */
  explain?: ((decision: { start: number; message: string }) => void) | undefined
  /** The savings that made the inlining pass choose each function. */
  inlineSavings?: ReadonlyMap<string, number>
  /** Components of the module that become functions, since inlining them adds too many lines. */
  functions?: ReadonlySet<string> | undefined
  /** Emit a stylesheet separately, optionally with a Vite import or a link for a standalone build. */
  css?: { import?: string; link?: string } | undefined
  /** The CSS modules the module imports, by their paths as written. */
  styleModules?: ReadonlyMap<string, StyleModule> | undefined
  goroutineTargets: ReadonlyMap<Goroutine, string>
  goroutineFacts?: GoroutineFacts | undefined
  dispatch?: ReadonlyMap<Goroutine, string>
  /** For `go`: where the worker module is (`./app.worker.js`), or in it, the functions it runs. */
  goroutines?:
    | {
        workerUrl: string
        kernels?: ReadonlyMap<string, ComputeEntry>
        schedule?: string
        nodeLoader?: string | undefined
      }
    | { targets: readonly string[]; kernels?: ReadonlyMap<string, ComputeEntry> }
    | undefined
  /** Pass the places of the operations of goroutines and channels to the runtime (trace.ts). */
  trace?: boolean | undefined
  traceFile?: string | undefined
  profileFile?: string | undefined
  /** How the module gets the runtime it uses: imported, by default, or in it (runtime.ts). */
  runtime?: RuntimeMode | undefined
  /** Markup of the server, `"markup": "html"`: templates of HTML and async components. */
  server?: boolean | undefined
  /** Data class and snapshot factory names needed in the worker module. */
  dataClasses?: ReadonlySet<string> | undefined
  snapshots?: ReturnType<typeof snapshotGoroutines> | undefined
  /** State of other modules that this one imports, `local → name there`: it only reads it. */
  shared?: ReadonlyMap<string, string> | undefined
  /** What each `export { ... } from` passes on in JS, with hidden names (reexports.ts). */
  reexports?: ReadonlyMap<ast.ExportFromDeclaration, readonly string[]> | undefined
}

/** A decorator of another module, with the types of the expressions of that module. */
export interface ImportedDecorator extends DecoratorSource {
  types: WeakMap<ast.Expression, Type> | null
  /** The components of that module its code uses, which go with it into the components here. */
  inline: InlinePackage | null
}
