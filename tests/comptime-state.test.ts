import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { compile as browser } from '../src/browser.ts'
import { mountWithDom } from './fake-dom.ts'

const trace = `
import { Component } from "rooklang/compiler"
comptime dec trace(target Component) {
  for field in target.states {
    field.onWrite((value) => quote { console.log(\${field.name}, $value) })
  }
}
`

it('inserts a single statement at a write even without a markup dependency', () => {
  const source =
    trace +
    `
@trace
comp Counter() {
  state count = 0
  return <button onClick={count++}>Go</button>
}
document.body.append(<Counter/>)
`
  const result = compileModule(source)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('count++;\n    console.log("count", count);')
  expect(result.code).not.toMatch(/stateHook|compiler|onWrite|updateCount|Object.is/)
  expect(browser(source, null, { markup: true }).code).toBe(result.code)

  const { body, output } = mountWithDom(source)

  expect(output).toEqual([])
  body.firstChild!.click()
  expect(output).toEqual(['count 1'])
})

it('distinguishes initialization, writes, changes and completed updates', () => {
  const source =
    trace +
    `
comptime dec phases(target Component) {
  for field in target.states {
    field.onInit((v) => quote { console.log("init", $v) })
    field.onChange((v) => quote { console.log("change", $v) })
    field.afterUpdate((v) => quote { console.log("after", $v) })
  }
}
@trace
@phases
comp Counter() {
  state count = 0
  count++
  func increment() { count++ }
  increment()
  return <div>
    <button onClick={count = 2}>Same</button>
    <button onClick={increment()}>Next</button>
    {count}
  </div>
}
document.body.append(<Counter/>)
`
  const { body, output } = mountWithDom(source)

  expect(output).toEqual(['init 0', 'count 1', 'change 1', 'count 2', 'change 2'])

  const buttons = body.findAll('button')

  buttons[0]!.click()
  buttons[1]!.click()
  expect(output.slice(5)).toEqual(['count 2', 'after 2', 'count 3', 'change 3', 'after 3'])
  expect(body.firstChild!.childNodes.at(-1)?.data).toBe(3)
})

it('groups writes per statement and preserves decorator order', () => {
  const { body, output } = mountWithDom(
    trace +
      `
comptime dec second(target Component) {
  for field in target.states {
    field.onWrite((v) => quote { console.log("second", $v) })
  }
}
@trace
@second
comp Pair() {
  state a = 1
  state b = 2
  func swap() { a, b = b, a }
  return <button onClick={swap()}>{a} {b}</button>
}
document.body.append(<Pair/>)
`,
  )

  body.firstChild!.click()
  expect(output).toEqual(['a 2', 'second 2', 'b 1', 'second 1'])
})

it('handles mutations through aliases and keeps return values', () => {
  const { body, output } = mountWithDom(
    trace +
      `
@trace
comp Stack() {
  state items = [1, 2]
  const alias = items
  func take() number { return alias.pop() ?? 0 }
  return <button onClick={console.log(take())}>{items.length}</button>
}
document.body.append(<Stack/>)
`,
  )

  body.firstChild!.click()
  expect(output).toEqual(['items 1', '2'])
})

it('isolates component instances and ignores a shadowing local', () => {
  const { body, output } = mountWithDom(
    trace +
      `
@trace
comp Counter() {
  state count = 0
  func local() { let count = 5; count++ }
  func increment() { local(); count++ }
  return <button onClick={increment()}>{count}</button>
}
document.body.append(<Counter/>, <Counter/>)
`,
  )
  const buttons = body.findAll('button')

  buttons[0]!.click()
  buttons[0]!.click()
  buttons[1]!.click()
  expect(output).toEqual(['count 1', 'count 2', 'count 1'])
})

it('checks generated hook code against the state type and forbids direct writes', () => {
  const component = '@trace\ncomp Counter() { state count = 0; return <p>{count}</p> }'

  for (const body of ['console.log($value.length)', 'count++', '$value = 0']) {
    const source = trace.replace('console.log(${field.name}, $value)', body) + component

    expect(compileModule(source).diagnostics.length, body).toBeGreaterThan(0)
  }
})

it('runs once for a write in a condition before the selected branch', () => {
  const { body, output } = mountWithDom(
    trace +
      `
@trace
comp Stack() {
  state items = [1, 2]
  func take() {
    if items.pop() == 2 { console.log("two") } else { console.log("other") }
  }
  return <button onClick={take()}>{items.length}</button>
}
document.body.append(<Stack/>)
`,
  )

  body.firstChild!.click()
  body.firstChild!.click()
  expect(output).toEqual(['items 1', 'two', 'items ', 'other'])
})

it('runs onWrite on mutations but onChange compares identities', () => {
  const { body, output } = mountWithDom(
    trace +
      `
comptime dec changes(target Component) {
  for field in target.states {
    field.onChange((value) => quote { console.log("changed", $value) })
  }
}
@trace
@changes
comp List() {
  state items = [1]
  return <div>
    <button onClick={items.push(2)}>push</button>
    <button onClick={items = [1, 2]}>replace</button>
  </div>
}
document.body.append(<List/>)
`,
  )

  for (const button of body.findAll('button')) button.click()
  expect(output).toEqual(['items 1,2', 'items 1,2', 'changed 1,2'])
})

it('instruments bindings and runs afterUpdate after the text has changed', () => {
  const { body, output } = mountWithDom(
    trace +
      `
comptime dec updated(target Component) {
  for field in target.states {
    field.afterUpdate((v) => quote { console.log(document.getElementById("readout")!.title) })
  }
}
@trace
@updated
comp Form() {
  state name = "a"
  return <div>
    <input bind:value={name}/>
    <span id="readout" title={name}>{name}</span>
  </div>
}
document.body.append(<Form/>)
`,
  )
  const input = body.findAll('input')[0]!

  input.value = 'b'
  input.dispatch('input')
  expect(output).toEqual(['name b', 'b'])
})

it('expands callbacks from another module with local block variables', async () => {
  const { check } = await import('../src/compiler/checker/checker.ts')
  const { parse } = await import('../src/compiler/parser/parser.ts')
  const module = check(
    parse(
      trace
        .replace('comptime dec', 'export comptime dec')
        .replace(
          'console.log(${field.name}, $value)',
          'const current = $value; console.log(current)',
        ),
    ).program,
  )
  const result = compileModule(
    `
import { trace } from "./trace.rk"
@trace
comp Counter() {
  state count = 0
  return <button onClick={count++}>Go</button>
}
document.body.append(<Counter/>)
`,
    { importModule: () => ({ exports: module.exports }) },
  )

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('const $$quote1 = count;')
  expect(result.code).not.toContain('trace.rk')
})
