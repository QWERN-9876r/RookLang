import { $$onRemove } from './markup.js'

/** A conditional element is read until its owning block is removed. */
export function $$bindRef(node, set) {
  set(node)
  $$onRemove(() => set(null))
}

/** Keep the list object stable even as the markup creates and removes its items. */
export function $$collectRef(node, list) {
  list.push(node)
  $$onRemove(() => {
    const index = list.indexOf(node)

    if (index !== -1) list.splice(index, 1)
  })
}

/** Keyed markup can move a node without recreating it. */
export function $$sortRefs(list) {
  list.sort((left, right) => {
    const position = left.compareDocumentPosition(right)

    if (position & 1) return 0 // Different fragments, while an outer block is being created.

    return position & 4 ? -1 : position & 2 ? 1 : 0
  })
}
