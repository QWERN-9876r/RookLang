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
import { $$workerBalance } from './worker-balance.js'
import { $$tracer, $$idleResources } from './trace.js'

export function $$serve(functions, kernels, portable) {
  return $$serveWorker(functions, kernels, portable, $$workerBalance)
}

// Inline modules without movable work need only the message protocol.
export async function $$serveWorker(functions, kernels, portable, setup) {
  // Traced in one thread, the functions run where `go` is called (trace.js).
  const inline = $$tracer()?.inline

  if (inline) return void Object.assign(inline, functions)

  const threads = 'node:worker_threads'
  const port =
    typeof postMessage === 'function'
      ? globalThis
      : (await import(/* webpackIgnore: true */ /* @vite-ignore */ threads)).parentPort
  const balance = portable && setup(port, functions, portable)
  const registry = $$registry()
  const traceKey = Symbol.for('rook.trace')
  let context
  let actor
  let traceId
  let trace
  let cliTrace
  let waitForChildren

  // Compute workers usually never see an actor. Allocate the listeners and
  // their child tracking state only on the first traced invocation.
  function enableTrace() {
    let nested = 0
    let turns = 0
    const children = new Set()
    const childWaiters = []
    const current = () => context?.getStore() ?? actor

    trace = {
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
    cliTrace = {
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
    waitForChildren = () =>
      children.size === 0 ? Promise.resolve() : new Promise((resolve) => childWaiters.push(resolve))
  }

  // The port to the main thread keeps the worker running.
  registry.idle = (key) => key !== registry.main && registry.ports.get(key)?.unref?.()
  port.postMessage({ hello: registry.key })

  // Preserve part-local indices and captures. An exception rejects the
  // loop promptly but cannot suppress the remaining independent parts.
  const parts = async (data) => {
    const [items, offset, ...captured] = data.args
    let from = offset

    for (const to of data.cuts) {
      try {
        await kernels[data.slot](items.subarray(from, to), from, ...captured)
      } catch (error) {
        try {
          $$post(registry.main, { failedPart: data.call, error }, false)
        } catch {
          port.postMessage({ failedPart: data.call, error: new Error(String(error)) })
        }
      }

      from = to
    }

    port.postMessage({ returned: data.call, owns: registry.states.size > 0 })
  }
  const failure = (data, error) => {
    try {
      $$post(registry.main, { returned: data.call, error, owns: registry.states.size > 0 }, false)
    } catch {
      $$post(
        registry.main,
        { returned: data.call, error: new Error(String(error)), owns: true },
        false,
      )
    }
  }
  // Only an exclusive direct await can omit the id. A worker that owns
  // channels must still tell the scheduler not to retire it.
  const compact = async (data) => {
    try {
      const run = kernels[data.slot]
      const value = await ('b' in data ? run(data.a, data.b) : run(data.a))

      if (typeof value === 'number' && !registry.states.size) return port.postMessage(value)

      const reply = { returned: data.call, value, owns: registry.states.size > 0 }

      if ($$primitive(value)) port.postMessage(reply)
      else $$post(registry.main, reply, false)
    } catch (error) {
      failure(data, error)
    }
  }
  const compute = async (data) => {
    // The compiler checked the body and the caller checked the arguments.
    // Keep await even for synchronous results to preserve turn ordering.
    try {
      const value = await kernels[data.slot](...data.args)

      if (value === undefined && !registry.states.size)
        return port.postMessage({ returned: data.call })

      const reply = { returned: data.call, value, owns: registry.states.size > 0 }

      if ($$primitive(value)) port.postMessage(reply)
      else $$post(registry.main, reply, false)
    } catch (error) {
      failure(data, error)
    }
  }

  const invoke = (fn, values, offset, width) => {
    switch (width) {
      case 0:
        return fn()

      case 1:
        return fn(values[offset])

      case 2:
        return fn(values[offset], values[offset + 1])

      default:
        return fn(...values.slice(offset, offset + width))
    }
  }

  const receive = async (data) => {
    if (data.assist || data.resumed) return balance(data)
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

      return $$connect(data.init, port, false)
    }

    if ('port' in data) return $$connect(data.port, data.through, true)
    if ('gone' in data) return $$gone(data.gone)
    if ('slots' in data) {
      const results = []
      let errors
      let offset = 0
      const same = typeof data.slots === 'number' ? kernels[data.slots] : null
      const count = same ? data.batch.length : data.slots.length

      for (let i = 0; i < count; i++) {
        const fn = same ?? kernels[data.slots[i]]

        try {
          if (data.widths) {
            const start = offset

            offset += data.widths[i]
            results.push(invoke(fn, data.batch, start, data.widths[i]))
          } else results.push(data.unary ? fn(data.batch[i]) : fn(...data.batch[i]))
        } catch (error) {
          errors ??= {}
          errors[i] = error
          results.push(undefined)
        }
      }

      return port.postMessage({ results, errors, owns: registry.states.size > 0 })
    }

    if ('batch' in data) {
      const results = data.batch.map(({ call, name, args, slot }) => {
        try {
          return {
            returned: call,
            value: slot === undefined ? functions[name](...args) : kernels[slot](...args),
          }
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

    if (actor !== undefined) {
      if (!trace) enableTrace()
      globalThis[traceKey] = diagnostic ? cliTrace : trace
    }

    if (!data.compute) {
      if (!data.args.every($$primitive)) $$adopt(data.args)
      $$reclassed(data)
    }

    const { main } = registry

    const execute = async () => {
      let timer
      const actor = data.actor

      try {
        const result = functions[data.name](...data.args)

        // A compiler-proven computation cannot suspend, even when the
        // generated loop is wrapped in an async function.
        if (
          !data.compute &&
          result !== null &&
          (typeof result === 'object' || typeof result === 'function')
        )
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
        if (actor !== undefined) trace.emit({ kind: 'end', actor })
        try {
          $$post(main, { returned: data.call, error, owns: registry.states.size > 0 }, false)
        } catch {
          $$post(main, { returned: data.call, error: new Error(String(error)), owns: true }, false)
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }

    return diagnostic ? context.run(data.actor, execute) : execute()
  }

  // The range kernel is scalar and cannot suspend. Keep going after a
  // failure, just as for separate fire-and-forget calls.
  const range = (data) => {
    const run = kernels[data.slot]
    const from = data.args[0]
    let errors

    let offset = 0

    for (let i = 0; i < data.span; i++) {
      try {
        if (data.steps) {
          const [slot, width] = data.steps[i % data.steps.length]
          const start = offset

          offset += width
          invoke(kernels[slot], data.args, start, width)
        } else run(i ? from + i : from)
      } catch (error) {
        errors ??= []
        errors.push(error)
      }
    }

    port.postMessage({
      returned: data.call,
      span: data.span,
      errors,
      owns: registry.states.size > 0,
    })
  }

  // Dispatch a compute packet without creating an extra async wrapper.
  const dispatch = (data) => {
    // Bootstrap a compute worker in the same event as its first packet.
    if (data.main !== undefined) {
      registry.main = data.main
      $$connect(data.main, port, false)
    }

    if (data.span) return range(data)

    if (data.cuts) return parts(data)
    if ('slot' in data) return data.args ? compute(data) : compact(data)

    return receive(data)
  }

  if (port.on) port.on('message', dispatch)
  else port.onmessage = (event) => dispatch(event.data)
}
