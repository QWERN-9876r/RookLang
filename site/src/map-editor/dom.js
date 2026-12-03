export function el(tag, props = {}, ...items) {
  const node = document.createElement(tag)

  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value
    else if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }

  node.append(...items)

  return node
}

export function button(text, props = {}) {
  return el('button', { type: 'button', ...props }, text)
}

export function choose(label, options, value) {
  const input = el('select', {}, ...options.map(([id, name]) => el('option', { value: id }, name)))

  input.value = String(value)

  return {
    input,
    node: el('label', {}, el('span', {}, label), el('span', { class: 'island-select' }, input)),
  }
}

export function list(items) {
  return el(
    'dl',
    {},
    ...items.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]),
  )
}
