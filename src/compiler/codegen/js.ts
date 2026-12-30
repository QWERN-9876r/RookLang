import type * as ast from '../ast.ts'
import type { SourceComment } from '../lexer/token.ts'
import { declarationsOf } from './analysis.ts'
import { CommentAnchors, type GeneratedJs } from './comments.ts'
import { originOf } from '../analysis/decorator-copy.ts'
import { snapshotLayout, snapshotTarget } from './struct-snapshots.ts'
import type { Live } from './reactive.ts'
import type { JsOptions } from './options.ts'
import { ServerComponentEmitter } from './server-components.ts'
import { moduleGo, runtimeCode, runtimeNames } from './runtime.ts'

export type { JsOptions } from './options.ts'

/** A component whose inlined copies add more lines than this to its module becomes a function. */
export const INLINE_LIMIT = 100

/**
 * Generates a readable ES module from a program that has parsed without errors. A component is
 * inlined where it is used, unless that adds more than INLINE_LIMIT lines compared to a function
 * and its calls. The module is generated again with each such candidate as a function, and the one
 * that saves the most goes first: that changes the sizes of the components inside it. A component
 * of another module is a candidate too; its function is in that module, and counts as one copy.
 */
export function generateJs(
  program: ast.Program,
  options: JsOptions,
  comments: readonly SourceComment[],
  firstStatement = program.body[0]?.start ?? program.end,
): GeneratedJs {
  const functions = new Set<string>()
  const savings = new Map<string, number>()
  const generate = (names: ReadonlySet<string>) => {
    const generator = new JsGenerator(program, {
      ...options,
      functions: names,
      explain: undefined,
    })
    const code = generator.generate()
    const lines = code.split('\n').filter((line) => line.trim() !== '').length

    return { code, lines, generator }
  }
  let current = generate(functions)

  while (true) {
    let best: (ReturnType<typeof generate> & { name: string; saved: number }) | null = null
    const { inlined, alwaysInlined } = current.generator

    for (const [name, { copies, lines }] of inlined) {
      // A function and its calls are larger than one copy, and save no more than the copies take.
      if (copies < 2 || lines <= INLINE_LIMIT || alwaysInlined.has(name)) continue

      const trial = generate(new Set([...functions, name]))
      const own = options.components?.has(name) ? Math.ceil(lines / copies) : 0
      const saved = current.lines - trial.lines - own

      if (saved > INLINE_LIMIT && (!best || saved > best.saved)) best = { ...trial, name, saved }
    }

    if (!best) {
      if (comments.length === 0 && !options.explain) {
        return { code: current.code, css: current.generator.css }
      }

      const anchors = new CommentAnchors(options.source)
      const commented = new JsGenerator(program, {
        ...options,
        functions,
        inlineSavings: savings,
        commentAnchors: anchors,
      })

      const code = commented.generate()

      return { ...anchors.resolve(code, comments, firstStatement), css: commented.css }
    }

    functions.add(best.name)
    savings.set(best.name, best.saved)
    current = best
  }
}

/** The whole module: its statements, plus the runtime that its code needs. */
class JsGenerator extends ServerComponentEmitter {
  css: string | undefined

  protected override expand(
    node: ast.ElementExpression,
    component: ast.ComponentDeclaration,
    live: Live | null,
  ): string {
    if (this.options.explain && this.functionComponents.has(component)) {
      const name = component.name.name
      const saved = this.options.inlineSavings?.get(name)
      const reason =
        saved !== undefined
          ? `inlining would add ${saved} lines to the module`
          : this.functionNames.has(component)
            ? 'the compiled function belongs to another module'
            : component.exported
              ? 'the component is exported'
              : this.valueNames.has(name)
                ? 'the component is used as a value'
                : component.htmlTag
                  ? 'the custom element has its own class'
                  : 'the component is recursive'

      this.explainAt(node, reason)
    }

    return super.expand(node, component, live)
  }

  protected override valueTag(
    node: ast.ElementExpression,
    value: ast.Expression,
    live: Live | null,
  ): string {
    this.explainAt(node, 'the component is selected at runtime')

    return super.valueTag(node, value, live)
  }

  protected override serverComponentUse(node: ast.ElementExpression): string {
    this.explainAt(node, 'server components compile to functions')

    return super.serverComponentUse(node)
  }

  private explainAt(node: ast.ElementExpression, reason: string): void {
    if (!this.options.explain || this.foreign.has(node)) return

    this.options.explain({
      start: originOf(node).start,
      message: `<${node.tag!.name}> uses a function: ${reason}`,
    })
  }

  private anonymousFactories(): void {
    for (const plan of this.options.snapshots?.anonymous.values() ?? []) {
      this.withScope(
        plan.captures.map((name) => [name, 'param']),
        () => {
          const names = plan.captures.map((name) => this.name(name))
          const methods = plan.node.members.filter((member) => member.kind === 'MethodDeclaration')
          const body = this.classBody(methods)

          this.line(`function ${plan.name}(${names.join(', ')}) {`)
          this.line(
            `  return { prototype: $$structType(class ${body}).prototype, capture: () => [${names.join(', ')}] };`,
          )
          this.line('}')
        },
      )
    }
  }

  generate(): string {
    this.withScope(declarationsOf(this.program.body), () => {
      this.markupDependencies()
      this.statements(this.program.body)
      this.webComponentClasses()
      this.hiddenExports()
      this.anonymousFactories()
    })

    const { goroutines } = this.options
    const inWorker = goroutines !== undefined && 'targets' in goroutines

    // The worker module runs the functions that `go` calls (see goroutines.ts).
    if (inWorker) {
      const names = goroutines.targets.map((name) => {
        const target = this.name(name)
        const factory = (binding: string) => this.name(binding)
        const loop = this.options.snapshots?.loops.get(name)
        const plan = this.options.snapshots?.targets.get(name)

        if (loop) {
          const { element, captures } = loop
          const fields = element ? snapshotLayout(element, factory) : 'null'
          const make = element ? factory(element.factory) : 'null'
          const captured = captures.some(Boolean)
            ? `, [${captures
                .map((entry) =>
                  entry ? `[${snapshotLayout(entry, factory)}, ${factory(entry.factory)}]` : 'null',
                )
                .join(', ')}]`
            : ''

          return `${target}: $$structLoop(${target}, ${fields}, ${make}${captured})`
        }

        return plan ? `${target}: ${snapshotTarget(target, plan, factory)}` : target
      })

      // Direct references keep the hot loop out of an argument-unpacking
      // wrapper. Slot order is shared with the dispatchers in the main module.
      const compute = Array.from(goroutines.kernels ?? [], ([name]) => this.name(name))
      const portable = this.portableWorkers()
      const serve = this.options.runtime === 'inline' && !portable ? '$$serveWorker' : '$$serve'
      const handlers =
        compute.length || portable
          ? `, [${compute.join(', ')}]${portable ? ', ' + portable : ''}`
          : ''

      this.lines.push(
        '',
        `const $$goroutines = { ${names.join(', ')} };`,
        `${serve}($$goroutines${handlers});`,
      )
    }

    let imports = 0

    while (this.lines[imports]?.startsWith('import ')) imports++

    const rest = this.lines.slice(imports)
    // The CSS of the components goes before the code, so that the page has it before the markup.
    const sheets = this.sheets()
    const styles = this.styleRegistrations(sheets)
    const inlineStyles = !this.options.css && sheets.length > 0

    if (this.options.css && sheets.length > 0) {
      this.css = sheets.map(([, css]) => css).join('\n')
    }

    // What is the module's own: its `go`, and the CSS of its components for their shadow roots.
    const hasGo = /(?<![.\w$])\$\$go(?![\w$])/.test(rest.join('\n'))
    const own = [
      ...(hasGo
        ? moduleGo(
            inWorker
              ? this.options.trace && !this.options.traceFile
                ? 'import.meta.url'
                : null
              : (goroutines?.workerUrl ?? ''),
            goroutines && 'nodeLoader' in goroutines ? goroutines.nodeLoader : undefined,
            this.options.trace,
            Boolean(this.options.profileFile),
          )
        : []),
      ...(hasGo && this.options.dispatch?.size && rest.some((line) => line.includes('$$go.wait('))
        ? [
            inWorker
              ? '$$go.wait = (fn, args) => $$goHere($$goroutines, fn, args, undefined, undefined, undefined, true);'
              : '$$go.wait = (name, args) => $$goWorker($$startWorker, name, args, undefined, undefined, true);',
          ]
        : []),
      ...(hasGo && goroutines && 'workerUrl' in goroutines && goroutines.schedule
        ? [goroutines.schedule]
        : []),
      ...(hasGo && goroutines && 'workerUrl' in goroutines
        ? Array.from(
            goroutines.kernels ?? [],
            ([, { slot, arity, kind }]) =>
              `$$go.c${slot} = $$computeWorker($$startWorker, ${slot}, ${arity}, "${kind}");`,
          )
        : []),
      ...this.stagePlans.map(
        (plan, i) => `$$go.s${i} = $$stageWorkers($$startWorker, $$go, ${plan});`,
      ),
      ...this.batchPlans.map(
        (plan, i) => `$$go.b${i} = $$batchWorker($$startWorker, $$go, ${plan});`,
      ),
      ...(inlineStyles ? ['const $$styles = [];'] : []),
    ]
    // The types that decode checks against, before the code that may decode at the top level.
    const types = this.decodeTypeLines()
    const mode = this.options.runtime ?? 'import'
    const body = [...own, ...types, ...styles, ...rest].join('\n')
    const runtime = runtimeCode(
      runtimeNames(body, Boolean(this.options.profileFile)),
      mode,
      Boolean(this.options.profileFile),
      inWorker ? body : undefined,
    )

    if (runtime.length === 0 && own.length === 0 && styles.length === 0 && !this.css) {
      return this.lines.length === 0 ? '' : `${this.lines.join('\n')}\n`
    }

    while (rest[0] === '') rest.shift()

    // The import of the runtime goes with the other imports; the runtime itself, after them.
    const head = this.lines.slice(0, imports)

    if (this.css && this.options.css?.import) {
      head.push(`import ${JSON.stringify(this.options.css.import)};`)
    }

    const sections = [
      mode === 'import' ? [...head, ...runtime] : head,
      mode === 'inline' ? runtime : [],
      own,
      types,
      styles,
      rest,
    ].filter((section) => section.length > 0)

    return `${sections.flatMap((section, i) => [...(i > 0 ? [''] : []), ...section]).join('\n')}\n`
  }
}
