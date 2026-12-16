import type { FakeNode } from './fake-dom.ts'

/** Native form properties whose behavior matters when generated markup changes them. */
export function formProperties(node: FakeNode): FakeNode {
  if (node.tagName === 'fieldset') {
    Object.defineProperty(node, 'disabled', {
      get: () => node.attributes.has('disabled'),
      set: (disabled: boolean) => {
        if (disabled) node.setAttribute('disabled', '')
        else node.removeAttribute('disabled')
      },
    })
  }

  if (node.tagName === 'select') {
    let selected: FakeNode | null | undefined
    const optionValue = (option: FakeNode | undefined) =>
      option?.value ?? option?.childNodes.join('') ?? ''

    Object.defineProperty(node, 'value', {
      get: () => {
        const options = node.findAll('option')

        if (selected === null) return ''

        return optionValue(selected && options.includes(selected) ? selected : options[0])
      },
      set: (value: string) => {
        const options = node.findAll('option')

        selected =
          options.length > 0
            ? (options.find((option) => optionValue(option) === value) ?? null)
            : undefined
      },
    })
  }

  return node
}
