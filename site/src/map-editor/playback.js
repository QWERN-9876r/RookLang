import { telemetry } from './results.js'

export function playback(ui, t, read, publish, fail, signal) {
  const observed = telemetry()
  const format = new Intl.NumberFormat()
  let active
  let queued = null
  let frame = 0
  let due = 0
  let renderedStatsAt = -Infinity
  let tickTime = 0

  function refresh(world, workers, paused, now) {
    const delivered = world.units.reduce((total, unit) => total + unit.trips, 0)
    const tick = `${t.tick} ${format.format(world.tick)}`
    const pace = paused ? t.paused : `${observed.hz(now)} Hz · ${tickTime.toFixed(1)} ms`

    ui.counts.textContent = `${tick} · ${t.deliveries} ${format.format(delivered)} · ${pace}`
    ui.live.textContent = `${t.live} · ${observed.describe(t)}`
    if (!ui.diagnostics.hidden) {
      ui.diagnostics.textContent = `${t.executor} 4 · ${t.threads} ${workers} · v[${world.areas.join(', ')}]`
    }
  }

  async function step(engine, advance, edit, interval) {
    try {
      const sample = await engine.step(advance, edit?.command ?? null)

      if (signal.aborted) return

      const now = performance.now()

      tickTime = sample.elapsed
      if (advance) observed.tick(now)
      if (edit) observed.ack(now - edit.start)
      publish(sample, now, interval, Boolean(edit))
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      active = null
    }
  }

  function run(now) {
    frame = 0
    if (signal.aborted || document.hidden) return
    frame = requestAnimationFrame(run)

    const { engine, renderer, enabled, paused, speed } = read()

    if (!engine || !renderer || !enabled) return
    if (renderer.draw(now, !paused)) observed.frame(now)
    if (now - renderedStatsAt >= 420) {
      refresh(engine.getWorld(), engine.workers, paused, now)
      renderedStatsAt = now
    }

    const interval = 50 / speed
    const advance = !paused && now >= due

    if (!active && (advance || queued)) {
      if (advance) due = now - due > interval ? now + interval : due + interval

      const edit = queued

      queued = null
      active = step(engine, advance, edit, interval)
    }
  }

  function resume() {
    observed.resume()
    due = performance.now()
    renderedStatsAt = -Infinity
    if (document.hidden && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }

    if (!document.hidden && !frame && !signal.aborted) frame = requestAnimationFrame(run)
  }

  document.addEventListener('visibilitychange', resume, { signal })
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true })
  resume()

  return {
    resume,
    wait: () => active,
    edit(command) {
      if (queued) return false
      queued = { command, start: performance.now() }

      return true
    },
    clear() {
      queued = null
      tickTime = 0
      observed.resume()
    },
  }
}
