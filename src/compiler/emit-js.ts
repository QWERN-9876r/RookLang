import type * as ast from './ast.ts'
import type { CheckResult } from './checker/checker.ts'
import { workerComments } from './codegen/comments.ts'
import type { ImportedComponent } from './codegen/imported.ts'
import { generateJs } from './codegen/js.ts'
import type { ImportedDecorator } from './codegen/options.ts'
import type { CompileResult, CoreCompileOptions } from './compile.ts'
import { workerUrl } from './runtime-module.ts'
import { flatBufferSchemas } from './declarations/flatbuffer-schema.ts'
import { goroutineTargets, workerProgram } from './analysis/goroutines.ts'
import type { SourceComment } from './lexer/token.ts'
import { reexportedNames } from './analysis/reexports.ts'
import { withoutMarks } from './source-map.ts'
import { snapshotGoroutines } from './analysis/struct-snapshots.ts'
import type { StyleModule } from './css/style-modules.ts'

export function emitJs(
  program: ast.Program,
  comments: readonly SourceComment[],
  source: string,
  options: CoreCompileOptions,
  styleModules: ReadonlyMap<string, StyleModule>,
  checked: CheckResult | undefined,
): Pick<CompileResult, 'code' | 'worker' | 'map' | 'workerMap' | 'css' | 'schemas'> {
  // Without the checker, only the data classes that the module declares are known.
  const dataClasses =
    checked?.dataClasses ??
    program.body.flatMap((each) =>
      each.kind === 'ClassDeclaration' && each.data ? [each.name.name] : [],
    )

  const targetsByNode = goroutineTargets(program)
  const facts = checked?.goroutineFacts
  const snapshots = snapshotGoroutines(targetsByNode, facts)
  const rewriteImports = options.rewriteImports ?? true
  const jsOptions = {
    source,
    rewriteImports,
    types: checked?.types,
    typeValues: checked?.typeValues,
    styleModules,
    css: options.css,
    explain: options.explain,
    runtime: options.runtime,
    trace: options.trace,
    traceFile: options.traceFile,
    profileFile: options.runtime === 'inline' ? undefined : options.profileFile,
    dataClasses: new Set([...dataClasses, ...snapshots.factories]),
    snapshots,
    goroutineTargets: targetsByNode,
    goroutineFacts: facts,
    server: options.markup === 'html',
    ...importedCode(program, options.importModule),
    reexports: reexportedNames(program, options.importModule),
  }
  const sourceName = options.sourceName ?? 'main.rk'
  const generated = generateJs(
    program,
    {
      ...jsOptions,
      goroutines: {
        workerUrl: options.workerUrl ?? workerUrl('main.rk', rewriteImports),
        nodeLoader: options.nodeLoader,
      },
    },
    comments,
  )
  const main = withoutMarks(generated, source, sourceName)
  const targets = [...new Set(targetsByNode.values())]
  const workerAst =
    targets.length > 0
      ? workerProgram(program, targetsByNode, jsOptions.dataClasses, facts?.captures)
      : undefined
  const worker = workerAst
    ? withoutMarks(
        generateJs(
          workerAst,
          { ...jsOptions, css: undefined, explain: undefined, goroutines: { targets } },
          workerComments(comments, program, workerAst, source),
          program.body[0]?.start ?? program.end,
        ),
        source,
        sourceName,
      )
    : undefined

  return {
    code: main.code,
    ...(options.schemas && { schemas: flatBufferSchemas(snapshots.targets, snapshots.loops) }),
    map: main.map,
    ...(generated.css === undefined ? {} : { css: generated.css }),
    ...(worker === undefined ? {} : { worker: worker.code, workerMap: worker.map }),
  }
}

/**
 * What the module imports from other `.rk` modules for the generator: decorators, whose code is
 * inlined, components, which are called or inlined, and state, whose changes it listens to.
 */
function importedCode(
  program: ast.Program,
  importModule: CoreCompileOptions['importModule'],
): {
  decorators: Map<string, ImportedDecorator>
  components: Map<string, ImportedComponent>
  shared: Map<string, string>
} {
  const found = new Map<string, ImportedDecorator>()
  const components = new Map<string, ImportedComponent>()
  const shared = new Map<string, string>()

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !statement.source.value.endsWith('.rk')) {
      continue
    }

    const result = importModule?.(statement.source.value)
    const exports = result && 'exports' in result ? result.exports : undefined
    const decorators = exports?.decorators

    for (const specifier of statement.namedImports) {
      const component = exports?.components?.get(specifier.imported.name)

      if (exports?.shared?.has(specifier.imported.name)) {
        shared.set(specifier.local.name, specifier.imported.name)
      }

      if (component) {
        components.set(specifier.local.name, {
          node: component.node,
          inline: component.inline,
          types: component.expressionTypes,
          root: component.root ?? 'is not known in advance',
        })
      }

      const info = decorators?.get(specifier.imported.name)

      if (!info) continue
      found.set(specifier.local.name, {
        node: info.node,
        moduleNames: info.moduleNames,
        types: info.expressionTypes,
        inline: info.inline,
      })
    }
  }

  return { decorators: found, components, shared }
}
