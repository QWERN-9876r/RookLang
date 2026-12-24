import { $$tracer } from './trace.js'

// Keep continuations on their original worker. Only a checked numeric
// suffix can cross the port. A module can have several inline runtimes.
const $$portable = Symbol.for('rook.portable')

// Dynamic bounds must be positive safe integers. An oversized or unknown
// inner range stays on the ordinary path to bound work between checkpoints.
function $$loopWeight(cost, args) {
  if (!Array.isArray(cost)) return cost ?? 1

  let weight = cost[0]

  for (let i = 1; i < cost.length; i++) {
    const n = args[cost[i]]

    if (!Number.isSafeInteger(n) || n < 1) return 0
    weight *= n
    if (weight > 65536) return 0
  }

  return weight
}

export function $$resumeWork(functions, name, args, nested = false) {
  const owner = functions[$$portable]

  if (!owner || !Object.hasOwn(owner.kernels, name) || $$tracer()) return

  const kernel = owner.kernels[name]
  const bound = kernel[1]

  if (args.length !== kernel[0] || !args.every(Number.isFinite)) return

  // Only positive, bounded private allocations can move. Preserve native
  // constructor validation, exceptions and coercions on the fallback path.
  if (kernel[7]) {
    let remaining = 4194304

    for (const index of kernel[7]) {
      const n = args[index]

      if (!Number.isSafeInteger(n) || n <= 0 || n > remaining) return
      remaining -= n
    }
  }

  const end = bound < 0 ? kernel[2] : args[bound]

  if (!Number.isSafeInteger(end) || end <= 0 || end * $$loopWeight(kernel[5], args) < 65536) return

  return owner.submit(name, args, nested)
}

// A checkpoint yields to the worker event loop only for long computations.
// The accumulator stays local; no reassociation or replay.
async function $$runPortable(kernel, args) {
  const bound = kernel[1]
  const run = kernel[4]
  const end = bound < 0 ? kernel[2] : args[bound]
  const buffers = kernel[6]?.(args)
  const period = end <= 2147483648 ? kernel[8] : 0
  const chunk = Math.floor(262144 / $$loopWeight(kernel[5], args))
  let sum = kernel[3]
  let deadline = globalThis.performance.now() + 6

  for (let from = 0; from < end; from += chunk) {
    const to = Math.min(from + chunk, end)

    // Leave the final iteration to the original kernel: it may also
    // transform the result. Every checkpoint retains its own deadline.
    let start = from

    if (period && to - from > period * 2) {
      const cycles = Math.floor((to - from - 1) / period)
      const before = buffers?.slice()
      const next = run(args, from, from + period, sum, buffers)

      sum += (next - sum) * cycles
      if (before)
        for (let i = 0; i < before.length; i++)
          buffers[i] = before[i] + (buffers[i] - before[i]) * cycles
      start += cycles * period
    }

    sum = run(args, start, to, sum, buffers)
    if (to < end && globalThis.performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      deadline = globalThis.performance.now() + 6
    }
  }

  return sum
}

export function $$workerBalance(port, functions, kernels) {
  let table
  const getTable = () => (table ??= typeof kernels === 'function' ? kernels() : kernels)

  let pending
  let id = 0
  let ready = []
  let active = 0
  const flush = () => {
    const jobs = ready

    ready = []

    // The first job stays local. Peers pull the excess from this
    // worker's queue. A single isolated await never needs an RPC.
    const own = active ? null : jobs.shift()

    if (jobs.length) port.postMessage({ offer: jobs })
    if (own) {
      active++
      execute(own).then((result) => {
        active--
        finish(result)
      })
    }
  }
  const finish = (result) => {
    const task = pending.get(result.id)

    pending.delete(result.id)
    if ('error' in result) task.reject(result.error)
    else task.resolve(result.value)
  }
  const execute = async (job) => {
    try {
      return { id: job.id, value: await $$runPortable(getTable()[job.name], job.args) }
    } catch (error) {
      return { id: job.id, error }
    }
  }

  functions[$$portable] = {
    get kernels() {
      return getTable()
    },
    submit(name, args, nested) {
      return new Promise((resolve, reject) => {
        pending ??= new Map()
        pending.set(id, { resolve, reject })
        ready.push({ id: id++, name, args })
        // Independent waits may resume in adjacent event-loop tasks.
        if (ready.length === 1) {
          if (nested) queueMicrotask(flush)
          else setTimeout(flush, 0)
        }
      })
    },
  }

  return (data) => {
    if (data.assist) execute(data.assist).then((result) => port.postMessage({ assisted: result }))
    else finish(data.resumed)
  }
}
