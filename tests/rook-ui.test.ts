import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import { mountWithDom } from './fake-dom.ts'

const ui = (name: string) => new URL(`../packages/rook-ui/${name}.rk`, import.meta.url).pathname

it('updates a single SVG path in place, including changes of grid and paint', () => {
  const icon = readFileSync(ui('icon'), 'utf8').replaceAll('export ', '')
  const { body } = mountWithDom(`${icon}
comp App() {
  state github = false
  return <button onClick={github = !github}>
    <Icon name={github ? 'github' : 'refresh'} />
  </button>
}
document.body.append(<App />)`)
  const svg = body.find('svg')
  const path = svg.find('path')
  const data = path.attributes.get('d')

  expect(svg.findAll('path')).toHaveLength(1)
  expect(data?.match(/M/g)).toHaveLength(4)
  body.find('button').click()
  expect(svg.find('path')).toBe(path)
  expect(path.attributes.get('d')).not.toBe(data)
  expect(svg.attributes.get('viewBox')).toBe('0 0 16 16')
  expect(svg.attributes.get('fill')).toBe('currentColor')
  body.find('button').click()
  expect(path.attributes.get('d')).toBe(data)
  expect(svg.attributes.get('viewBox')).toBe('0 0 24 24')
  expect(svg.attributes.get('stroke')).toBe('currentColor')
})

it('emits path literals without a runtime builder or a reactive list', () => {
  const filename = ui('icon')
  const result = compile(readFileSync(filename, 'utf8'), { filename })

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('M15 3h6v6M10 14 21 3M18 13v6')
  expect(result.code).not.toMatch(/function path\(|\$\$list/)
})

it('checks the icon control contract at compilation only', () => {
  const filename = ui('icon-link')
  const source = readFileSync(filename, 'utf8')
  const result = compile(source, { filename })

  expect(result.diagnostics).toEqual([])
  expect(result.code).not.toMatch(/iconControl|rooklang\/compiler|\$\$list|function path\(/)

  const broken = compile(source.replace('label string', 'label ?string'), { filename })

  expect(broken.diagnostics.map((item) => item.message)).toContain(
    'declare icon IconName and label string on IconLink',
  )
})
