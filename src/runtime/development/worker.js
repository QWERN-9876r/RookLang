import { $$inspectionEvent, $$withInspectActor } from './inspection.js'
// The worker: runs the calls the pool sends, reports their results and forwards trace events.

import {
  $$adopt,
  $$connect,
  $$gone,
  $$incoming,
  $$primitive,
  $$post,
  $$reclassed,
  $$registry,
} from './threads.js'
import { $$tracer, $$idleResources } from './trace.js'
import { $$profileNow, $$profileSpan } from './performance.js'
import { $$inspectionConfigure } from './inspection.js'

export async function $$serve(functions) {
  // Traced in one thread, the functions run where `go` is called (trace.js).
  const inline = $$tracer()?.inline

  if (inline) return void Object.assign(inline, functions)

  const threads = 'node:worker_threads'
  const port =
    typeof postMessage === 'function'
      ? globalThis
      : (await import(/* webpackIgnore: true */ /* @vite-ignore */ threads)).parentPort
  const registry = $$registry()
  const traceKey = Symbol.for('rook.trace')
  let context
  let actor
  let traceId
  let nested = 0
  let turns = 0
  const children = new Set()
  const childWaiters = []
  const current = () => context?.getStore() ?? actor
  const trace = {
    actor: current,
    get id() {
      return traceId
    },
    emit(event, id = traceId) {
      if (event.kind === 'end' && children.delete(event.actor) && children.size === 0) {
        childWaiters.splice(0).forEach((resolve) => resolve())
      }

      port.postMessage({ trace: event, traceId: id })
    },
    go(name, line, args) {
      const actor = current()
      const task = `${actor}/${name}-${++nested}`

      if (!context) children.add(task)
      trace.emit({ kind: 'go', actor, task, line, ...(context ? {} : { args }) })

      return task
    },
    run: (who, run) => (context ? context.run(who, run) : run()),
  }
  const cliTrace = {
    diagnostic: true,
    actor: current,
    get id() {
      return traceId
    },
    emit(event) {
      if (['chan', 'end', 'go', 'turn'].includes(event.kind)) trace.emit(event)
    },
    go: trace.go,
    run: trace.run,
    turn(line, op = 'await', channel) {
      const task = ++turns

      this.emit({ kind: 'turn', actor: current(), task, phase: 'wait', line, op, channel })

      return task
    },
    resume(task, line) {
      this.emit({ kind: 'turn', actor: current(), task, phase: 'resume', line })
    },
  }
  const waitForChildren = () =>
    children.size === 0 ? Promise.resolve() : new Promise((resolve) => childWaiters.push(resolve))

  // The port to the main thread keeps the worker running.
  registry.idle = (key) => key !== registry.main && registry.ports.get(key)?.unref?.()
  port.postMessage({ hello: registry.key })

  const receive = async (data) => {
    if ('rookInspectionSession' in data)
      return $$inspectionConfigure(
        data.rookInspectionSession,
        port,
        registry.key,
        data.rookInspectionClock,
      )
    if ('route' in data || 'op' in data || 'answer' in data) return $$incoming(registry.main, data)
    if ('rookProbe' in data) {
      const id = data.rookProbe
      const pool = globalThis[Symbol.for('rook.goroutines')]
      const idle = $$idleResources() && (!pool || (await pool.probe(id)))

      port.postMessage({ rookProbe: id, idle })

      return
    }

    if ('init' in data) {
      registry.main = data.init
      $$inspectionConfigure(null, port, registry.key)

      return $$connect(data.init, port, false)
    }

    if ('port' in data) return $$connect(data.port, data.through, true)
    if ('gone' in data) return $$gone(data.gone)
    if ('batch' in data) {
      const results = data.batch.map(({ call, name, args }) => {
        try {
          return { returned: call, value: functions[name](...args) }
        } catch (error) {
          return { returned: call, error }
        }
      })

      return port.postMessage({ results, owns: registry.states.size > 0 })
    }

    actor = data.actor
    traceId = data.traceId

    const diagnostic = typeof traceId === 'string' && traceId.startsWith('cli:')

    if (diagnostic && !context) {
      const hooks = 'node:async_hooks'
      const { AsyncLocalStorage } = await import(/* webpackIgnore: true */ /* @vite-ignore */ hooks)

      context ??= new AsyncLocalStorage()
    }

    if (actor !== undefined) globalThis[traceKey] = diagnostic ? cliTrace : trace

    if (!data.args.every($$primitive)) $$adopt(data.args)
    $$reclassed(data)

    const { main } = registry

    const execute = async () => {
      let timer
      const actor = data.actor
      const started = $$profileNow(data.profile)
      let failed = false

      const id = `task:${main}:${data.call}`

      $$inspectionEvent('goroutine starts', id, {
        category: 'goroutine',
        name: data.name,
        state: 'running',
        source: data.profile,
        worker: registry.key,
      })
      try {
        const result = $$withInspectActor(id, () => functions[data.name](...data.args))

        if (result !== null && (typeof result === 'object' || typeof result === 'function'))
          timer = setTimeout(() =>
            port.postMessage({ free: data.call, owns: registry.states.size > 0 }),
          )

        const value = await result

        if (actor !== undefined && !diagnostic) await waitForChildren()
        if (actor !== undefined) {
          if (!diagnostic) trace.emit({ kind: 'return', actor, value })
          trace.emit({ kind: 'end', actor })
        }

        const reply = { returned: data.call, value, owns: registry.states.size > 0 }

        if ($$primitive(value)) port.postMessage(reply)
        else $$post(main, reply, false)
      } catch (error) {
        failed = true
        if (actor !== undefined) trace.emit({ kind: 'end', actor })
        try {
          $$post(main, { returned: data.call, error, owns: registry.states.size > 0 }, false)
        } catch {
          $$post(main, { returned: data.call, error: new Error(String(error)), owns: true }, false)
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        if (started !== undefined)
          $$profileSpan(data.profile, data.name, 'Worker', started, [
            ['Task', `${main}:${data.call}`],
            ['Worker', registry.key],
            ['Outcome', failed ? 'Failed' : 'Returned'],
          ])
      }
    }

    return diagnostic ? context.run(data.actor, execute) : execute()
  }

  if (port.on) port.on('message', receive)
  else port.onmessage = (event) => receive(event.data)
}
