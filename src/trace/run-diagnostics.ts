interface TraceEvent {
  kind: string
  actor?: string
  task?: number | string
  phase?: 'wait' | 'resume'
  line?: string
  op?: string
  channel?: string
  name?: string
}

interface Actor {
  line?: string
  waits: Map<number, TraceEvent>
}

interface Pool {
  probe(id: number): Promise<boolean>
}

const traceKey = Symbol.for('rook.trace')
const poolKey = Symbol.for('rook.goroutines')

/** A live program keeps its pending locations, never its channel payloads or event history. */
export function diagnoseRun(report: boolean): { end(): void } {
  const globals = globalThis as Record<symbol, unknown>
  const actors = new Map<string, Actor>([['main', { waits: new Map() }]])
  const channels = new Map<string, string>()
  let tasks = 0
  let turns = 0
  let revision = 0
  let round = 0
  let checked = -1
  let probing = false
  let deadlocked = false

  const emit = (event: TraceEvent): void => {
    revision++
    if (event.kind === 'chan' && event.channel && event.name) {
      channels.set(event.channel, event.name)
    } else if (event.kind === 'go' && typeof event.task === 'string') {
      actors.set(event.task, { line: event.line, waits: new Map() })
    } else if (event.kind === 'end' && event.actor) {
      actors.delete(event.actor)
    } else if (event.kind === 'turn' && event.actor && typeof event.task === 'number') {
      const waits = actors.get(event.actor)?.waits

      if (event.phase === 'wait') waits?.set(event.task, event)
      else waits?.delete(event.task)
    }
  }

  globals[traceKey] = {
    id: 'cli:run',
    diagnostic: true,
    actor: () => 'main',
    emit,
    go(name: string, line?: string) {
      const task = `${name}-${++tasks}`

      emit({ kind: 'go', actor: 'main', task, line })

      return task
    },
    turn(line: string, op: string, channel?: string) {
      const task = ++turns

      emit({ kind: 'turn', actor: 'main', task, line, op, channel, phase: 'wait' })

      return task
    },
    resume(task: number) {
      emit({ kind: 'turn', actor: 'main', task, phase: 'resume' })
    },
  }

  const waitingOnChannels = (): boolean => {
    const active = [...actors.values()]
    const channels = (actor: Actor) => [...actor.waits.values()].some((wait) => wait.op !== 'await')

    return (
      active.some(channels) &&
      active.every((actor) => actor.waits.size > 0) &&
      process
        .getActiveResourcesInfo()
        .every((type) => type === 'MessagePort' || type === 'PipeWrap' || type === 'TTYWrap')
    )
  }

  const print = (): void => {
    for (const [name, actor] of actors) {
      const waits = Array.from(actor.waits.values())
      const concrete = waits.filter((wait) => wait.op !== 'await')
      const messages = (concrete.length ? concrete : waits).map(({ line, op, channel }) =>
        [op, channel && (channels.get(channel) ?? 'channel'), line && `at ${line}`]
          .filter(Boolean)
          .join(' '),
      )

      console.error(
        `  ${name}: ${[...new Set(messages)].join(', ') || `running or queued${actor.line ? ` since ${actor.line}` : ''}`}`,
      )
    }
  }

  const deadlock = (): void => {
    deadlocked = true
    console.error('rook: deadlock: all remaining goroutines are waiting')
    print()
    process.exitCode = 1
  }

  // When worker message ports keep Node alive, ask every worker whether its loop has timers or
  // I/O. Require two quiet rounds with no Rook activity so that messages already sent can settle.
  const poll = async (): Promise<void> => {
    if (probing || !waitingOnChannels()) {
      if (!probing) checked = -1

      return
    }

    const pool = globals[poolKey] as Pool | undefined

    if (!pool) return
    probing = true

    const snapshot = revision
    const idle = await pool.probe(++round).catch(() => false)

    probing = false
    if (!idle || snapshot !== revision || !waitingOnChannels()) {
      checked = -1

      return
    }

    if (checked === revision) {
      deadlock()
      process.exit(1)
    }

    checked = revision
  }
  const interval = setInterval(() => void poll(), 125).unref()

  process.on('beforeExit', () => {
    if (!deadlocked && waitingOnChannels()) deadlock()
    if (!deadlocked && actors.has('main') && !process.exitCode) {
      console.error('rook: the program stopped with an unresolved await')
      process.exitCode = 13
    }
  })
  process.once('exit', () => {
    clearInterval(interval)
    if (report && !deadlocked) {
      console.error(`rook: trace: ${actors.size} live goroutine${actors.size === 1 ? '' : 's'}`)
      print()
    }
  })

  return { end: () => emit({ kind: 'end', actor: 'main' }) }
}
