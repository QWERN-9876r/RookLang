import { brush, height, MAX_SLOPE, plan } from '../../examples/js/map-editor/world.js'
import { previewLine } from './renderer.js'

const PAN_DISTANCE = 4
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

export function mapInput(ui, t, state, signal) {
  const view = ui.viewport
  const pointers = new Map()
  let gesture
  let keyboard = -1
  let shore = null
  let space = false
  let tool = 'select'

  function listen(type, use, options = {}) {
    view.addEventListener(type, use, { signal, ...options })
  }

  function positions(pos) {
    if (tool === 'building') return [pos]

    return brush(state.world().size, pos, Number(ui.brush.input.value))
  }

  function command(cells, activeTool = tool) {
    return { tool: activeTool, positions: cells, type: Number(ui.construction.input.value) }
  }

  function highlight(shape, operation) {
    const patch = plan(state.world(), operation)

    state.render().preview(shape, !patch.reason)
    if (!state.pending()) state.message(t.errors[patch.reason] ?? '', Boolean(patch.reason))
  }

  function bank(pos) {
    const h = height(state.world().cells[pos])

    return h > 0 && Math.abs(h - 2) <= MAX_SLOPE
  }

  function hover(hit) {
    if (!hit || tool === 'select') {
      state.render()?.preview([], true)

      return
    }

    const pos = hit.pos

    if (tool === 'bridge') {
      if (shore === null) {
        state.render().preview([pos], true)

        return
      }

      highlight(previewLine(state.world().size, shore, pos), command([shore, pos]))
    } else {
      const tiles = positions(pos)

      highlight(tiles, command(tiles))
    }
  }

  function apply(hit, collected) {
    if (!hit) return

    const pos = hit.pos

    if (tool === 'select') return state.select(hit)
    if (tool === 'bridge') {
      if (shore === null) {
        if (!bank(pos)) {
          state.message(t.errors.bridgeShore, true)

          return
        }

        shore = pos
        state.render().preview([pos], true)
        state.message(t.bridgeHint)

        return
      }

      const ends = [shore, pos]
      const preview = previewLine(state.world().size, shore, pos)

      shore = null
      state.edit(command(ends), preview)

      return
    }

    const tiles = collected?.size ? [...collected] : positions(pos)

    state.edit(command(tiles), tiles)
  }

  listen('pointerdown', (event) => {
    if (!state.enabled() || (event.button !== 0 && event.button !== 2 && event.button !== 1)) return
    view.setPointerCapture(event.pointerId)
    if (event.pointerType === 'mouse') view.focus({ preventScroll: true })

    const point = { x: event.clientX, y: event.clientY }

    pointers.set(event.pointerId, point)
    if (pointers.size > 1) {
      gesture = null
      state.render().preview([], true)

      return
    }

    const pan = space || event.button !== 0 || tool === 'select'
    const hit = state.render().hit(point.x, point.y, tool === 'select')
    const paint = !pan && tool !== 'bridge' && tool !== 'building'
    const touched = new Set(paint && hit ? positions(hit.pos) : [])

    gesture = { start: point, hit, pan, paint, last: hit?.pos, touched, dragged: false }
    if (paint && hit) highlight([...touched], command([...touched]))
  })

  listen('pointermove', (event) => {
    if (!state.enabled()) return

    const point = { x: event.clientX, y: event.clientY }
    const previous = pointers.get(event.pointerId)
    const render = state.render()

    if (previous) pointers.set(event.pointerId, point)
    if (pointers.size > 1 && previous) {
      const other = [...pointers].find(([id]) => id !== event.pointerId)[1]
      const before = distance(other, previous)

      if (before > 2) render.zoom(distance(other, point) / before)
      render.pan((point.x - previous.x) / 2, (point.y - previous.y) / 2)

      return
    }

    if (gesture && previous) {
      if (distance(gesture.start, point) >= PAN_DISTANCE) gesture.dragged = true
      if (gesture.pan && gesture.dragged) {
        render.pan(point.x - previous.x, point.y - previous.y)

        return
      }

      if (gesture.paint) {
        const hit = render.hit(point.x, point.y, false)

        if (hit && gesture.last !== hit.pos) {
          const points = previewLine(state.world().size, gesture.last ?? hit.pos, hit.pos)

          for (const pos of points) {
            for (const tile of positions(pos)) gesture.touched.add(tile)
          }

          gesture.last = hit.pos

          const all = [...gesture.touched]

          highlight(all, command(all))
        }

        return
      }
    }

    if (event.pointerType === 'mouse') hover(render.hit(point.x, point.y, false))
  })

  function up(event, cancelled) {
    if (!pointers.has(event.pointerId)) return
    pointers.delete(event.pointerId)

    const current = gesture

    gesture = null
    if (!current || cancelled || !state.enabled() || pointers.size) return
    if (current.pan && (current.dragged || event.button !== 0 || space)) return

    const hit = current.paint
      ? (current.hit ?? (current.last != null ? { pos: current.last } : null))
      : state.render().hit(event.clientX, event.clientY, tool === 'select')

    apply(hit, current.touched)
  }

  listen('pointerup', (event) => up(event, false))
  listen('pointercancel', (event) => up(event, true))
  listen('lostpointercapture', (event) => up(event, true))
  listen('pointerleave', () => {
    if (!gesture && shore === null && !state.pending()) state.render()?.preview([], true)
  })
  listen('contextmenu', (event) => event.preventDefault())
  listen(
    'wheel',
    (event) => {
      if (!state.enabled()) return
      event.preventDefault()
      state.render().zoom(Math.exp(-event.deltaY * (event.deltaMode ? 0.035 : 0.0015)))
    },
    { passive: false },
  )

  listen('keydown', (event) => {
    if (event.target !== view || !state.enabled()) return

    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const direction = arrows[event.key]
    const render = state.render()
    const size = state.world().size

    if (direction) {
      event.preventDefault()
      if (event.shiftKey || space) {
        render.pan(direction[0] * -40, direction[1] * -40)

        return
      }

      if (keyboard < 0 || keyboard >= size ** 2) keyboard = size * (size / 2 + 4) + size / 2 - 16

      const x = Math.max(0, Math.min(size - 1, (keyboard % size) + direction[0]))
      const z = Math.max(0, Math.min(size - 1, Math.floor(keyboard / size) + direction[1]))

      keyboard = z * size + x
      if (tool === 'select') state.cell(keyboard)
      else hover({ pos: keyboard })
    } else if ([' ', 'Enter', 'Escape', '+', '=', '-'].includes(event.key)) {
      event.preventDefault()
      if (event.key === ' ') space = true
      else if (event.key === 'Enter' && keyboard >= 0) apply({ pos: keyboard })
      else if (event.key === 'Escape') {
        shore = null
        state.dismiss()
        render.preview([], true)
        state.message('')
      } else if (event.key !== 'Enter') render.zoom(event.key === '-' ? 0.8 : 1.25)
    }
  })
  listen('keyup', (event) => {
    if (event.key === ' ') space = false
  })
  listen(
    'blur',
    () => {
      space = false
    },
    { capture: true },
  )

  return {
    tool(value) {
      tool = value
      shore = null
      state.render()?.preview([], true)
      state.message('')
    },
    reset() {
      keyboard = -1
      shore = null
      space = false
      pointers.clear()
      gesture = null
    },
  }
}
