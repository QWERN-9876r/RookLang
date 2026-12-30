import type * as ast from '../ast.ts'
import { widenLiterals, type Type } from '../checker/types.ts'
import { type Reactive, type Source, type Write, updatesOf } from './reactive.ts'
import { StateHookEmitter, writeHooks } from './state-hooks.ts'
import { functionValues, startsWithObjectLiteral } from './analysis.ts'
import { sharedWrites } from './shared.ts'
import { ARROW } from './syntax.ts'
import { withFirst } from './update-branches.ts'

/**
 * Updates after changes of component state. Each state variable gets an update function; every
 * place that changes the variable calls it. Those places are written before it is known what the
 * update needs, so they get a marker that is replaced at the end of the component (see
 * resolveMarkers): by the call, by the only update statement, or by nothing.
 */
export abstract class UpdateEmitter extends StateHookEmitter {
  /** The component whose code is being written, if it has state or reactive properties. */
  protected reactive: Reactive | null = null
  /** Inside event handlers, which cannot run before the markup exists. */
  protected inHandler = 0
  /**
   * Inside code that runs while live markup is created or updated: its expressions, the functions
   * they call and the callbacks they pass (`items.map(item => ...)`). Changes there do not update
   * the markup, which would update it again; code that runs later (handlers) is not included.
   */
  protected rendering = 0
  protected observing = false
  protected observationOwner: string | null = null

  protected override observedReceiver(node: ast.Expression, receiver: string): string {
    return this.rendering > 0 || this.observing
      ? (this.reactive?.observation(node, receiver, this.observationOwner) ?? receiver)
      : receiver
  }
  /** Functions that live markup gives as values: they run later, not while it is rendered. */
  private readonly later = new WeakSet<ast.Expression>()

  /**
   * After a statement that changes state of the module, the updates of the components that read
   * it; code that renders markup changes none, as with the state of a component.
   */
  protected override writeStatement(node: ast.Statement): void {
    if (node.kind === 'FuncDeclaration' && node.stateHook) {
      const source = this.reactive?.sources.get(node.stateHook.name)

      if (source) this.withRendering(1, () => this.registerStateHook(node, source))

      return
    }

    const shared =
      this.rendering > 0 ? [] : sharedWrites(node, this.shared, (each) => this.typeOf(each))

    if (shared.length === 0) {
      this.statementWithUpdates(node)

      return
    }

    const notify = () => {
      for (const name of shared) {
        const listeners = this.shared.listeners.get(name)!

        if (this.options.trace) {
          this.line(
            `$$traceReactive({ kind: "state", name: ${JSON.stringify(name)}, value: ${this.name(name)} });`,
          )
        }

        this.line(`$$changed(${listeners});`)
      }
    }

    if (node.kind !== 'ReturnStatement' && node.kind !== 'ThrowStatement') {
      this.statementWithUpdates(node)
      notify()

      return
    }

    // The value is computed first, then the updates run, then the function leaves.
    const values = node.kind === 'ThrowStatement' ? [node.argument] : node.values
    const temp = this.temp()

    this.withHoisting(true, () => {
      const rendered = values.map((value) => this.expression(value, ARROW))

      this.line(
        `const ${temp} = ${rendered.length === 1 ? rendered[0]! : `[${rendered.join(', ')}]`};`,
      )
    })
    notify()
    this.line(`${node.kind === 'ThrowStatement' ? 'throw' : 'return'} ${temp};`)
  }

  /** After a statement that changes state, the update of what depends on it. */
  private statementWithUpdates(node: ast.Statement): void {
    const { reactive } = this

    if (reactive && this.fn === reactive.setup && reactive.declaresRenderFunction(node)) {
      this.withRendering(this.rendering + 1, () => super.writeStatement(node))

      return
    }

    // A write in a condition must be observed once, before either branch can run or return.
    if (
      reactive &&
      this.rendering === 0 &&
      node.kind === 'IfStatement' &&
      !node.init &&
      this.writtenSources(reactive, node.condition).some((source) => source.hooks)
    ) {
      const condition: ast.Identifier = {
        kind: 'Identifier',
        name: this.temp(),
        start: node.condition.start,
        end: node.condition.end,
      }

      this.statement({
        kind: 'VariableDeclaration',
        keyword: 'const',
        names: [condition],
        values: [node.condition],
        type: null,
        body: null,
        isPublic: false,
        exported: false,
        start: node.start,
        end: node.condition.end,
      })
      super.writeStatement({ ...node, condition })

      return
    }

    // The body itself runs before the markup exists, but the derived values it changes stay right.
    if (reactive && this.fn === reactive.setup && this.rendering === 0) {
      const changed = this.writtenSources(reactive, node)

      super.writeStatement(node)
      for (const source of changed) {
        if (source.hooks) for (const hook of writeHooks(source, this.indent())) this.line(hook)
        for (const computation of source.computations) this.line(computation)
        // The parent of a bound property gets the value the body gave it.
        if (source.bound) this.line(source.bound)
      }

      return
    }

    const written = this.changedBy(node)

    if (written.length === 0) {
      super.writeStatement(node)

      return
    }

    switch (node.kind) {
      case 'ReturnStatement':
      case 'ThrowStatement': {
        // The update goes between computing the value and leaving the function.
        const values = node.kind === 'ThrowStatement' ? [node.argument] : node.values
        const temp = this.temp()

        this.withHoisting(true, () => {
          const rendered = values.map((value) => this.expression(value, ARROW))
          const value = rendered.length === 1 ? rendered[0]! : `[${rendered.join(', ')}]`

          this.line(`const ${temp} = ${value};`)
        })
        this.updates(written)
        this.line(`${node.kind === 'ThrowStatement' ? 'throw' : 'return'} ${temp};`)

        return
      }

      case 'IfStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'SwitchStatement':
        // The change is in a condition: update at the start of every branch, before anything in
        // it can leave the function, and after the statement.
        super.writeStatement(withFirst(node, (position) => this.markers(written, position)))
        this.updates(written)

        return

      default:
        super.writeStatement(node)
        this.updates(written)
    }
  }

  protected override changesState(body: ast.Expression): boolean {
    return this.changedBy(body).length > 0
  }

  protected withRendering<T>(rendering: number, emit: () => T): T {
    const saved = this.rendering

    this.rendering = rendering
    try {
      return emit()
    } finally {
      this.rendering = saved
    }
  }

  /** Records a place that changes a source and returns its marker; see resolveMarkers. */
  protected write(source: Source, skip: number | null = null): string {
    source.writes.push({ early: this.inHandler === 0, skip })

    return `\uE000${source.id}${skip === null ? '' : `:${skip}`}\uE001`
  }

  /** The type from the checker; literal types count as their base types here (`"all"` → string). */
  protected typeOf(node: ast.Expression): Type | undefined {
    const type = this.options.types?.get(node)

    return type && widenLiterals(type)
  }

  /** State that a statement changes, when it runs after the component's markup is created. */
  private changedBy(node: ast.Node): Source[] {
    const { reactive } = this

    if (!reactive || this.fn === reactive.setup || this.rendering > 0) return []

    return this.writtenSources(reactive, node)
  }

  private writtenSources(reactive: Reactive, node: ast.Node): Source[] {
    const sources = reactive.writtenBy(node, (expression) => this.typeOf(expression))

    return [...sources].filter((source) => !source.hooks || this.lookup(source.name) === 'state')
  }

  private updates(sources: readonly Source[]): void {
    for (const source of sources) this.line(`${this.write(source)};`)
  }

  /** Marker statements for the start of a branch, at `position` in the source. */
  private markers(sources: readonly Source[], position: number): ast.Statement[] {
    return sources.map((source) => {
      const expression: ast.Identifier = {
        kind: 'Identifier',
        name: this.write(source),
        start: position,
        end: position,
      }

      return { kind: 'ExpressionStatement', expression, start: position, end: position }
    })
  }

  /** `() => value`, evaluated by a helper when the markup is created and on updates. */
  protected liveFunction(node: ast.Expression): string {
    const text = this.liveExpression(node)

    return `() => ${startsWithObjectLiteral(node) ? `(${text})` : text}`
  }

  /**
   * An expression that is evaluated again on updates: elements inside it are created in place,
   * so that each evaluation creates new ones. A function that it gives as a value, as to a property
   * `onAdd={() => count++}`, runs later, so what it changes updates the markup as it does in the
   * value the markup was created with.
   */
  protected liveExpression(node: ast.Expression, precedence = ARROW): string {
    for (const value of functionValues(node)) this.later.add(value)

    return this.withRendering(this.rendering + 1, () =>
      this.withHoisting(false, () => this.expression(node, precedence)),
    )
  }

  protected override expression(
    node: ast.Expression,
    minPrecedence: number,
    forceParens = false,
  ): string {
    return this.later.has(node)
      ? this.withRendering(0, () => super.expression(node, minPrecedence, forceParens))
      : super.expression(node, minPrecedence, forceParens)
  }
}

/**
 * Replaces the markers of a component's sources: by the call of the update function, by the only
 * update statement, or by nothing when no markup depends on the source.
 */
export function resolveMarkers(block: string, reactive: Reactive, trace = false): string {
  const sources = new Map<number, Source>()

  for (const source of reactive.sources.values()) sources.set(source.id, source)

  // `$$watch(...)` of state of the module stays if something depends on it.
  const listened = block.replace(
    /^([ \t]*)\uE004(\d+)\uE004(.*)\n/gm,
    (line, indent: string, id: string, text: string) => {
      const source = sources.get(Number(id))

      if (!source) return line

      return updatesOf(source).length > 0 ? `${indent}${text}\n` : ''
    },
  )

  return listened.replace(
    /^([ \t]*)\uE000(\d+)(?::(\d+))?\uE001;\n/gm,
    (line, indent: string, id: string, skip: string | undefined) => {
      const source = sources.get(Number(id))

      if (!source) return line

      const dependents = needed(source, { early: false, skip: skip ? Number(skip) : null })

      if (dependents.length === 0) return ''

      const text = inlinesUpdate(source, trace) ? dependents[0]! : `${source.update}();`

      return `${indent}${text}\n`
    },
  )
}

/**
 * The update statements that a place changing the source needs: the computations, the call that
 * gives a bound property to the parent, then the updates of the nodes.
 */
export function needed(source: Source, write: Write): string[] {
  return [
    ...(source.hooks?.writes ?? []),
    ...(source.hooks?.changes ?? []),
    ...source.computations,
    ...(source.bound ? [source.bound] : []),
    ...source.dependents.filter((_, i) => i !== write.skip),
    ...(source.hooks?.after ?? []),
  ]
}

/** One place changes the source, after the markup exists, and needs one update statement. */
export function inlinesUpdate(source: Source, trace = false): boolean {
  if (trace || source.hooks?.previous) return false

  const [write] = source.writes

  if (source.writes.length !== 1 || write!.early) return false

  const dependents = needed(source, write!)

  return dependents.length === 1 && !dependents[0]!.includes('\n')
}
