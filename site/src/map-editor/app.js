import { plan } from '../../examples/js/map-editor/world.js'
import { button, el } from './dom.js'
import { mapInput } from './input.js'
import { inspect } from './inspect.js'
import { compare, TRIALS } from './measure.js'
import { panel, QUALITY, setTool, TOOLS } from './panel.js'
import { playback } from './playback.js'
import { sourceTabs } from './tabs.js'
import { renderMap } from './renderer.js'
import { retryLoad } from './retry.js'
import { drawResults } from './results.js'
import './island.css'
import './island-responsive.css'

const engines = {
  rook: (ru) =>
    ru ? import('../../examples/ru/map-editor.rk') : import('../../examples/map-editor.rk'),
  javascript: (ru) =>
    ru
      ? import('../../examples/ru/js/map-editor/map-editor.js')
      : import('../../examples/js/map-editor/map-editor.js'),
}

export function mountIsland(host, t, russian) {
  const life = new AbortController()
  const { signal } = life
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const ui = panel(t, host)
  const supported =
    globalThis.crossOriginIsolated === true &&
    typeof SharedArrayBuffer !== 'undefined' &&
    typeof Worker !== 'undefined'
  const world = () => engine?.getWorld()
  const on = (node, type, fn) => node.addEventListener(type, fn, { signal })
  let engine
  let renderer
  let api
  let selected = null
  let settings = -1
  let version = 'rook'
  let transition
  let measurement
  let measurementAbort
  let pending = false
  let paused = false
  let loading = false
  let broken = false

  function message(text, invalid = false) {
    ui.message.textContent = text
    ui.message.dataset.invalid = String(invalid)
  }

  function select(selection) {
    selected = selection
    if (engine && renderer) updateInspector(world(), selected, renderer)
  }

  function controls() {
    const locked = loading || Boolean(measurementAbort)
    const editable = Boolean(engine && renderer?.available && !locked && !broken)

    for (const control of [
      ...ui.tools,
      ui.brush.input,
      ui.construction.input,
      ui.regions,
      ...Object.values(ui.camera),
    ]) {
      control.disabled = !editable
    }

    for (const control of [
      ui.reset,
      ui.size.input,
      ui.population.input,
      ui.speed.input,
      ui.quality.input,
    ]) {
      control.disabled = locked
    }

    ui.play.disabled = !editable
    ui.play.textContent = paused ? t.play : t.pause
    ui.run.disabled = loading || broken || !engine || !renderer?.available
    ui.run.textContent = measurementAbort ? t.cancel : t.compare
    ui.tabs.forEach((item, index) => {
      item.disabled = locked && index !== 0
    })
  }

  function fail(error) {
    paused = true
    broken = true

    const retry = button(t.retry, { onclick: () => start(version) })

    ui.task.hidden = false
    ui.task.replaceChildren(
      el('span', {}, t.error),
      el('small', {}, String(error.message ?? error)),
      retry,
    )
    controls()
  }

  function progress(label) {
    ui.task.hidden = false
    ui.task.replaceChildren(
      el('span', { class: 'island-spinner', 'aria-hidden': 'true' }),
      el('span', {}, label),
    )
  }

  function edit(command, shape = command.positions) {
    if (!engine || !renderer?.available || loading || broken || measurementAbort) return
    if (pending) {
      message(t.busy)

      return
    }

    const patch = plan(world(), command)

    renderer.preview(shape, !patch.reason)
    if (patch.reason) {
      message(t.errors[patch.reason] ?? patch.reason, true)

      return
    }

    pending = realtime.edit(command)
    if (pending) message(t.painting)
  }

  function update(sample, now, period, wasEdit) {
    if (!renderer) return
    renderer.update(sample.world, sample.patch.cells, now, period)
    if (wasEdit) {
      pending = false
      if (sample.patch.reason) message(t.errors[sample.patch.reason] ?? sample.patch.reason, true)
      else {
        const { add, remove } = sample.patch

        if (add) selected = { kind: 'home', id: add.id }
        else if (remove >= 0) selected = null
        renderer.preview([], true)
        message(t.command)
      }
    }

    updateInspector(sample.world, selected, renderer)
  }

  const updateInspector = inspect(ui, t, select, (pos) =>
    edit({ tool: 'remove', positions: [pos], type: 0 }),
  )
  const realtime = playback(
    ui,
    t,
    () => ({
      engine,
      renderer,
      enabled: tabs.current() === 'map' && !loading && !broken && !measurementAbort,
      paused,
      speed: Number(ui.speed.input.value),
    }),
    update,
    fail,
    signal,
  )
  const tabs = sourceTabs(
    ui,
    t,
    russian,
    () => loading || Boolean(measurementAbort),
    realtime.resume,
    start,
    signal,
  )
  const input = mapInput(
    ui,
    t,
    {
      world,
      render: () => renderer,
      enabled: () =>
        Boolean(engine && renderer?.available && !loading && !broken && !measurementAbort),
      pending: () => pending,
      message,
      edit,
      select(hit) {
        const current = world()
        const unit = current.units.find((item) => item.pos === hit.pos)
        const home = current.homes.find((item) => item.pos === hit.pos)
        const cell = { kind: 'cell', id: hit.pos }

        if (hit.home !== undefined || (home && selected?.kind !== 'home'))
          select({ kind: 'home', id: hit.home ?? home.id })
        else if (hit.unit !== undefined || (unit && selected?.kind !== 'unit'))
          select({ kind: 'unit', id: hit.unit ?? unit.id })
        else select(cell)
      },
      cell: (pos) => select({ kind: 'cell', id: pos }),
      dismiss: () => select(null),
    },
    signal,
  )

  async function rebuild(next) {
    const wasPaused = paused && Boolean(engine)
    const old = engine

    await realtime.wait()
    realtime.clear()
    engine = null
    await old?.close()
    if (signal.aborted) return
    api = await engines[next](russian)
    if (signal.aborted) return

    const quality = Number(ui.quality.input.value)

    progress(t.models)
    if (settings !== quality || !renderer) {
      renderer?.dispose()
      renderer = renderMap(ui.viewport, QUALITY[quality], reduced)
      settings = quality
    }

    progress(t.workers)
    engine = await api.createEngine(
      Number(ui.size.input.value),
      Number(ui.population.input.value),
      supported ? api.liveMode : 1,
      supported,
    )
    if (signal.aborted) return

    const warnings = [!supported && t.noShared, !renderer.available && t.noWebgl].filter(Boolean)

    ui.warning.hidden = !warnings.length
    ui.warning.textContent = warnings.join(' ')
    paused = wasPaused || !renderer.available
    pending = false
    selected = null
    input.reset()
    renderer.update(world(), null, performance.now(), 50)
    renderer.setRegions(!ui.diagnostics.hidden)
    renderer.draw(performance.now(), !paused)
    updateInspector(world(), selected, renderer)
    ui.task.hidden = true
    realtime.resume()
  }

  function start(next, initial = false) {
    if (loading || signal.aborted) return
    loading = true
    broken = false
    version = next
    controls()
    progress(t.loading)
    message('')
    ui.runState.textContent = ''
    drawResults(ui.results, t, null, supported)
    transition = (initial ? retryLoad(() => rebuild(next), signal) : rebuild(next))
      .catch((error) => {
        if (!signal.aborted) fail(error)
      })
      .finally(() => {
        loading = false
        controls()
      })
  }

  async function measure() {
    const controller = new AbortController()

    measurementAbort = controller
    controls()
    pending = false
    realtime.clear()
    input.reset()
    message('')
    drawResults(ui.results, t, null, supported)
    await realtime.wait()
    if (signal.aborted) return

    const parameters = {
      size: world().size,
      population: world().population,
      quality: settings,
      parallel: supported,
    }

    try {
      const both = await Promise.all(
        Object.entries(engines).map(async ([name, load]) => [
          name,
          (await load(russian)).createEngine,
        ]),
      )

      await compare(
        Object.fromEntries(both),
        parameters,
        {
          initial(snapshot) {
            renderer.update(snapshot, null, performance.now(), 1)
            renderer.select(null, -1, [])
          },
          publish(sample) {
            const now = performance.now()

            renderer.update(sample.world, sample.patch.cells, now - 1, 1)
            renderer.draw(now, false, true)
          },
          status(mode, trial, language) {
            const name = language === 'rook' ? t.rook : t.jsName

            ui.runState.textContent = `${t.measuring} · ${name} · ${t.modes[mode]} · ${trial + 1}/${TRIALS}`
          },
          result(result) {
            drawResults(ui.results, t, result, supported)
          },
        },
        controller.signal,
      )
      ui.runState.textContent = t.verified
    } catch (error) {
      ui.runState.textContent = controller.signal.aborted
        ? t.stopped
        : (t.errors[error.message] ?? String(error))
    } finally {
      measurementAbort = null
      if (!signal.aborted) {
        renderer.update(world(), null, performance.now(), 50)
        updateInspector(world(), selected, renderer)
        controls()
        realtime.resume()
      }
    }
  }

  ui.tools.forEach((item, i) =>
    on(item, 'click', () => {
      setTool(ui, TOOLS[i])
      input.tool(TOOLS[i])
    }),
  )
  on(ui.reset, 'click', () => {
    paused = false
    start(version)
  })
  on(ui.play, 'click', () => {
    paused = !paused
    controls()
    realtime.resume()
  })
  on(ui.speed.input, 'change', () => realtime.resume())
  for (const select of [ui.size, ui.population, ui.quality])
    on(select.input, 'change', () => start(version))
  on(ui.camera.frame, 'click', () => renderer?.frame())
  on(ui.camera.zoomIn, 'click', () => renderer?.zoom(1.25))
  on(ui.camera.zoomOut, 'click', () => renderer?.zoom(0.8))
  on(ui.close, 'click', () => {
    select(null)
    ui.viewport.focus()
  })
  on(ui.regions, 'click', () => {
    ui.diagnostics.hidden = !ui.diagnostics.hidden
    ui.regions.setAttribute('aria-pressed', String(!ui.diagnostics.hidden))
    renderer?.setRegions(!ui.diagnostics.hidden)
  })
  on(ui.run, 'click', () => {
    if (measurementAbort) measurementAbort.abort()
    else measurement = measure()
  })

  start('rook', true)

  return () => {
    life.abort()
    tabs.close()
    measurementAbort?.abort()
    void Promise.allSettled([transition, measurement, realtime.wait()]).then(async () => {
      renderer?.dispose()
      await engine?.close()
    })
  }
}
