import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import { mountWithDom } from './fake-dom.ts'

function errors(source: string): string[] {
  return compile(source, { markup: true }).diagnostics.map(({ message }) => message)
}

describe('nullable browser components', () => {
  it('gives raw null to a decorator and inserts no nodes without one', () => {
    const { body } = mountWithDom(`
dec fallback() {
    return (content ?Element) => <section>{content ?? <b>Missing</b>}</section>
}
@fallback
comp Empty() {
    return null
}
comp Bare() { return null }
document.body.append(<main><Bare /><Empty /></main>)
`)

    expect(body.find('main').childNodes).toHaveLength(1)
    expect(body.find('b').childNodes[0]?.data).toBe('Missing')
  })

  it('rejects a wrapper that expects an element when a return can be null', () => {
    expect(
      errors(`
dec frame() { return (content Element) => <main>{content}</main> }
@frame
comp Page() { return null }
`),
    ).toEqual([expect.stringContaining('@frame wraps Element, but Page returns null')])
  })
})

describe('refs in control flow', () => {
  it('sets and clears nullable refs as markup branches change', () => {
    const { body, output } = mountWithDom(`
comp App() {
    state visible = true
    ref note ?HTMLParagraphElement
    ref status ?HTMLSpanElement
    return <main>
        <button id="toggle" onClick={visible = !visible}>Toggle</button>
        <button id="read" onClick={console.log(note?.id ?? "-", status?.id ?? "-")}>Read</button>
        {if visible { <p id="shown" ref={note} /> }}
        {switch visible { case false: <span id="hidden" ref={status} /> }}
    </main>
}
document.body.append(<App />)
`)

    body.byId('read')!.click()
    body.byId('toggle')!.click()
    body.byId('read')!.click()
    body.byId('toggle')!.click()
    body.byId('read')!.click()
    expect(output).toEqual(['shown -', '- hidden', 'shown -'])
  })

  it('keeps a list ref in DOM order after keyed moves and removals', () => {
    const { body, output } = mountWithDom(`
comp App() {
    state items = ["a", "b", "c"]
    ref rows HTMLLIElement[]
    return <main>
        <button id="change" onClick={items = ["c", "a"]}>Change</button>
        <button id="read" onClick={console.log(rows.map(row => row.id).join(","))}>Read</button>
        <ul>{for item in items with key item { <li id={item} ref={rows}>{item}</li> }}</ul>
    </main>
}
document.body.append(<App />)
`)
    const first = body.find('li')

    body.byId('read')!.click()
    body.byId('change')!.click()
    body.byId('read')!.click()
    expect(output).toEqual(['a,b,c', 'c,a'])
    expect(body.find('ul').childNodes).toContain(first)
  })

  it('reuses the same ref in all returns and takes attributes from the chosen one', () => {
    const { body } = mountWithDom(`
comp Page(early bool) {
    ref main
    if early {
        return <p ref={main} id="early">Early</p>
    }
    return <p ref={main} id="late">Late</p>
}
comp App() {
    ref page HTMLParagraphElement
    return <main><Page ref={page} early={false} /></main>
}
document.body.append(<App />)
`)

    expect(body.byId('early')).toBeNull()
    expect(body.byId('late')?.childNodes[0]?.data).toBe('Late')
  })
})
