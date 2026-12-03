import {
  adjacent,
  BRIDGE,
  cost,
  FOREST,
  height,
  region,
  ROAD,
  walkable,
} from '../../examples/js/map-editor/world.js'
import { Flow, PATH_BUDGET } from '../../examples/js/map-editor/navigation.js'
import { button, el, list } from './dom.js'

export function inspect(ui, t, onSelect, onRemove) {
  const heading = el('h3')
  const data = el('div', { class: 'island-fields' })
  const actions = el('div', { class: 'island-inspect-actions' })
  const hint = el('p', {}, t.selectHint)
  const number = new Intl.NumberFormat()
  const amount = (n) => number.format(n)
  const cellLabel = (world, pos) => `${pos % world.size}, ${Math.floor(pos / world.size)}`
  let current = ''
  let navVersion = ''
  let flow = null
  let displayedRoute = ''
  let lastValues = ''

  ui.selection.replaceChildren(hint, heading, data, actions)

  function route(world, unit, destination) {
    if (!destination || unit.next < 0) return []

    const key = `${destination.id}/${world.size}/${world.areas.join()}`

    if (key !== navVersion) {
      flow = new Flow(destination.pos, world.cells, world.size)
      navVersion = key
    }

    while (flow.pending && !flow.settled[unit.pos]) flow.work(PATH_BUDGET)

    const next = [unit.pos]
    let pos = unit.pos

    while (pos !== destination.pos) {
      pos = flow.step(pos)
      if (pos < 0) return []
      next.push(pos)
    }

    return next
  }

  return function update(world, selected, renderer) {
    if (!world) return

    const home =
      selected?.kind === 'home' ? world.homes.find((item) => item.id === selected.id) : null
    const unit = selected?.kind === 'unit' ? world.units[selected.id] : null
    const pos = home?.pos ?? unit?.pos ?? (selected?.kind === 'cell' ? selected.id : -1)
    const id = selected && pos >= 0 ? `${selected.kind}/${selected.id}` : ''

    if (current !== id || !id) {
      ui.inspector.dataset.open = String(Boolean(id))
      current = id
    }

    if (pos < 0) {
      heading.hidden = data.hidden = actions.hidden = true
      hint.hidden = false
      if (displayedRoute) renderer.select(null, -1, [])
      displayedRoute = ''

      return
    }

    heading.hidden = data.hidden = actions.hidden = false
    hint.hidden = true

    const value = world.cells[pos]
    const h = height(value)
    const tile = world.homes.find((item) => item.pos === pos)
    const resident = world.units.find((item) => item.pos === pos)
    const destination = unit ? world.homes.find((item) => item.id === unit.job) : null
    const path = unit ? route(world, unit, destination) : []
    const mark = `${id}/${value}/${path.join()}/${pos}`

    if (mark !== displayedRoute) {
      renderer.select(selected, pos, path)
      displayedRoute = mark
    }

    const surface =
      value & BRIDGE
        ? 6
        : h <= 0
          ? 0
          : value & ROAD
            ? 5
            : value & FOREST
              ? 4
              : h === 1
                ? 1
                : h >= 8
                  ? 3
                  : 2
    const field = [
      [t.coordinates, cellLabel(world, pos)],
      [t.region, String(region(pos, world.size) + 1)],
    ]
    let label

    if (home) {
      label = t.names[home.type]

      const connection = adjacent(pos, world.size).filter(
        (other) => world.cells[other] & (ROAD | BRIDGE) && cost(value, world.cells[other]),
      ).length

      field.push(
        [t.id, String(home.id)],
        [
          t.purpose,
          home.type < 2 ? t.receive : `${t.produce} · ${home.type === 2 ? t.wood : t.stone}`,
        ],
        [t.wood, amount(home.wood)],
        [t.stone, amount(home.stone)],
        [t.connections, String(connection)],
      )
    } else if (unit) {
      label = `${t.unit} #${unit.id}`

      const status =
        unit.job < 0 && unit.state === 5
          ? t.unassigned
          : unit.next === -2
            ? t.calculating
            : t.states[unit.state]

      field.push(
        [t.cargo, unit.cargo === 1 ? t.wood : unit.cargo === 2 ? t.stone : t.none],
        [t.destination, destination ? `${t.names[destination.type]} #${destination.id}` : t.none],
        [t.state, status],
        [t.route, path.length ? `${path.length} ${t.cells}` : t.none],
        [t.deliveries, amount(unit.trips)],
      )
    } else {
      label = t.cell
      field.push(
        [t.height, amount(h)],
        [t.surface, t.surfaces[surface]],
        [t.canCross, walkable(value) ? t.yes : t.no],
        [t.object, tile ? t.names[tile.type] : resident ? `${t.unit} #${resident.id}` : t.none],
      )
    }

    const values = JSON.stringify([label, field])

    if (lastValues !== values) {
      heading.textContent = label
      data.replaceChildren(list(field))
      lastValues = values
    }

    const actionId = `${id}/${tile?.id}/${resident?.id}`

    if (actions.dataset.current === actionId || actions.contains(document.activeElement)) return
    actions.dataset.current = actionId

    const links = []

    if (selected.kind !== 'cell')
      links.push(button(t.cell, { onclick: () => onSelect({ kind: 'cell', id: pos }) }))
    if (tile && !home)
      links.push(
        button(t.names[tile.type], { onclick: () => onSelect({ kind: 'home', id: tile.id }) }),
      )
    if (resident && !unit)
      links.push(
        button(`${t.unit} #${resident.id}`, {
          onclick: () => onSelect({ kind: 'unit', id: resident.id }),
        }),
      )
    if (home) links.push(button(t.remove, { class: 'island-remove', onclick: () => onRemove(pos) }))
    actions.replaceChildren(...links)
  }
}
