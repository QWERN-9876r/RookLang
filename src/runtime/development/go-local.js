import { $$rookError } from './errors.js'
import { $$inspectActor, $$inspectionEvent, $$withInspectActor } from './inspection.js'
import { $$profileNow, $$profileTask } from './performance.js'
import { $$copy, $$registry } from './threads.js'
import { $$tracer } from './trace.js'

export function $$goHere(functions, fn, args, line, actor, profile) {
  const copies = $$copy(args)
  const run = typeof fn === 'function' ? fn : functions[fn]
  const trace = $$tracer()
  const goroutine =
    actor ?? trace?.go(typeof fn === 'function' ? fn.name || 'func' : fn, line, args)
  const id = 'local-task:' + Math.random().toString(36).slice(2)
  const name = typeof fn === 'function' ? fn.name || 'func' : fn
  const parent = $$inspectActor()
  const changed = (state, finished = false) =>
    $$inspectionEvent('goroutine ' + state, id, {
      category: 'goroutine',
      name,
      parent,
      state,
      source: profile ?? line,
      finished,
    })
  let ended = false

  changed('waiting for a worker')

  const start = () => {
    changed('running')

    const invoke = () => $$withInspectActor(id, () => run(...copies))
    const result = goroutine !== undefined && trace?.run ? trace.run(goroutine, invoke) : invoke()

    if (goroutine === undefined) return result

    return Promise.resolve(result)
      .then((value) => {
        if (!trace?.diagnostic) trace?.emit({ kind: 'return', actor: goroutine, value })

        return value
      })
      .finally(() => {
        trace?.emit({ kind: 'end', actor: goroutine })
      })
  }
  const queuedAt = $$profileNow(profile)
  let cancel
  const cancelled = new Promise((_, reject) => (cancel = reject))
  const task = $$profileTask(
    profile,
    typeof fn === 'function' ? fn.name || 'func' : fn,
    'Local task',
    queuedAt,
    Promise.race([cancelled, Promise.resolve().then(() => cancel && start())]),
  )

  void task.then(
    () => {
      if (!ended) changed('returned', true)
      ended = true
    },
    () => {
      if (!ended) changed('failed', true)
      ended = true
    },
  )
  $$registry().cancels.set(task, () => {
    if (ended) return
    ended = true
    changed('cancelled', true)
    task.catch(() => {})
    cancel(new $$rookError('goroutine cancelled'))
    cancel = null
  })

  if (goroutine !== undefined) trace?.track?.(task, goroutine)

  return task
}
