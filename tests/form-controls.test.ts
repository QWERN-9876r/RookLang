import { describe, expect, it } from 'vitest'
import { mountWithDom } from './fake-dom.ts'

describe('form controls in markup', () => {
  it('reflects fieldset disabled changes and keeps ARIA values as strings', () => {
    const { body } = mountWithDom(`
comp Demo() {
    state locked = false

    return <main>
        <button onClick={locked = !locked}>Toggle</button>
        <fieldset disabled={locked} aria-disabled={locked}><input /></fieldset>
        <fieldset disabled={locked ? '' : null}><input /></fieldset>
        <fieldset disabled><input /></fieldset>
    </main>
}

document.body.append(<Demo />)
`)
    const [group, byPresence, bare] = body.findAll('fieldset')
    const toggle = body.find('button')

    expect(bare!.disabled).toBe(true)
    for (const disabled of [false, true, false]) {
      expect(group!.disabled).toBe(disabled)
      expect(group!.attributes.has('disabled')).toBe(disabled)
      expect(group!.attributes.get('aria-disabled')).toBe(String(disabled))
      expect(byPresence!.disabled).toBe(disabled)
      toggle.click()
    }
  })

  it('binds a select after appending static options and listens for changes', () => {
    const { body } = mountWithDom(`
comp Demo() {
    state selected = 'b'

    return <main>
        <select bind:value={selected}>
            <option value="a">First</option>
            <option value="b">Second</option>
        </select>
        <p>{selected}</p>
    </main>
}

document.body.append(<Demo />)
`)
    const select = body.find('select')

    expect(select.value).toBe('b')
    select.value = 'a'
    select.dispatch('change')
    expect(String(body.find('p'))).toBe('<p>a</p>')
  })

  it('reapplies the bound value after reactive options are added or replaced', () => {
    const { body } = mountWithDom(`
comp Demo() {
    state selected = 'b'
    state options = ['a', 'b']

    return <main>
        <select bind:value={selected}>
            {for option in options with key option { <option value={option}>{option}</option> }}
        </select>
        <button onClick={options = ['x']}>Replace</button>
        <button onClick={options = ['a', 'b']}>Restore</button>
        <button onClick={selected = 'a'}>Select a</button>
        <p>{selected}</p>
    </main>
}

document.body.append(<Demo />)
`)
    const select = body.find('select')

    expect(select.value).toBe('b')
    body.find('button', 0).click()
    expect(select.value).toBe('')
    expect(String(body.find('p'))).toBe('<p>b</p>')
    body.find('button', 1).click()
    expect(select.value).toBe('b')
    body.find('button', 2).click()
    expect(select.value).toBe('a')
  })
})
