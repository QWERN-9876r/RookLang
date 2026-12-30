import { beforeAll, describe, expect, it } from 'vitest'
import { loadGrammar, scopeOf, scopesOf } from './textmate.ts'

// Words of the VS Code grammar that are keywords only in some places and names elsewhere.

beforeAll(loadGrammar)

describe('VS Code grammar: contextual keywords', () => {
  it('colours comptime decorators, code types and splices inside quote', () => {
    const source = `export comptime dec scene(target Component) {
  target.markup.append((parent, child) => quote { $parent.addChild($child) })
}
@scene
comp View() { return <text /> }`

    expect(scopeOf(source, 'comptime')).toBe('storage.type.function')
    expect(scopesOf(source, 'scene')).toEqual([
      'entity.name.function.decorator',
      'entity.name.function.decorator',
    ])
    expect(scopeOf(source, 'quote')).toBe('keyword.control')
    expect(scopesOf(source, '$')).toEqual([
      'punctuation.definition.splice',
      'punctuation.definition.splice',
    ])
    expect(
      scopeOf(
        'comptime func twice(x Code<number>) Code<number> { return quote { $x + $x } }',
        'Code',
      ),
    ).toBe('support.type.primitive')
    expect(scopeOf('const $parent = 1', '$parent')).not.toBe('punctuation.definition.splice')
  })

  it('colours named and anonymous structs and keeps struct an ordinary name elsewhere', () => {
    expect(scopeOf('export struct Product {', 'struct')).toBe('storage.type.struct')
    expect(scopeOf('const cart = struct{', 'struct')).toBe('storage.type.struct')
    expect(scopeOf('let struct = 1', 'struct')).not.toBe('storage.type.struct')
    expect(scopeOf('struct Vec3 { x int }', 'int')).toBe('support.type.primitive')
  })

  it('colours the struct keyword in a hover signature without colouring fields named struct', () => {
    expect(scopeOf('struct SharedEntities', 'struct')).toBe('storage.type.struct')
    expect(scopesOf('struct Example {\nstruct SharedEntities\n}', 'struct')).toEqual([
      'storage.type.struct',
      'variable.other.readwrite',
    ])
  })

  it('colours as and delete only where they are keywords', () => {
    expect(scopeOf('const n = x as number', 'as')).toBe('keyword.operator.expression.as')
    expect(scopeOf('const as = 1', 'as')).not.toBe('keyword.operator.expression.as')
    expect(scopeOf('    delete scores[name]', 'delete')).toBe('keyword.operator.expression.delete')
    expect(scopeOf('<p onClick={delete counts.a} />', 'delete')).toBe(
      'keyword.operator.expression.delete',
    )
    expect(scopeOf('const f = (delete number) => delete', 'delete')).not.toBe(
      'keyword.operator.expression.delete',
    )
  })

  it('treats ref as a keyword only at the start of a declaration', () => {
    expect(scopeOf('    ref input', 'ref')).toBe('storage.type.state')
    expect(scopeOf('    ref box HTMLElement', 'ref')).toBe('storage.type.state')
    expect(scopeOf('let ref = 1', 'ref')).toBe('variable.other.readwrite')
    expect(scopeOf('ref = 2', 'ref')).toBe('variable.other.readwrite')
  })

  it('treats state as a keyword only at the start of a declaration', () => {
    expect(scopeOf('    state count = 0', 'state')).toBe('storage.type.state')
    expect(scopeOf('let state = load()', 'state')).toBe('variable.other.readwrite')
    expect(scopeOf('state = 2', 'state')).toBe('variable.other.readwrite')
  })

  it('treats type as a keyword only at the start of a statement, and colours void and never', () => {
    expect(scopeOf('type Id string', 'type')).toBe('storage.type')
    expect(scopeOf('export type Pair<A, B any> { first A }', 'Pair')).toBe('entity.name.type')
    expect(scopeOf('const type = blob.type', 'type')).toBe('variable.other.readwrite')
    expect(scopeOf('func mime(type string) {', 'type')).not.toBe('storage.type')
    expect(scopeOf('func fail() never {', 'never')).toBe('support.type.primitive')
    expect(scopeOf('close() Promise<void>', 'void')).toBe('support.type.primitive')
  })

  it('colours export on each type alias and on the component that follows them', () => {
    const source = `export type ButtonKind "primary" | "secondary" | "ghost"

export type ButtonSize "sm" | "md" | "lg"

export comp Button() { return <button /> }`

    expect(scopesOf(source, 'export')).toEqual(Array(3).fill('keyword.control.import'))
    expect(scopesOf(source, 'type')).toEqual(['storage.type', 'storage.type'])
    expect(scopeOf(source, 'ButtonSize')).toBe('entity.name.type')
    expect(scopesOf('export type A string;  export type B number', 'export')).toEqual([
      'keyword.control.import',
      'keyword.control.import',
    ])
  })

  it('colours a call with type arguments, and keeps a comparison', () => {
    expect(scopeOf('const n = create<number>()', 'create')).toBe('entity.name.function')
    expect(scopeOf('const b = boxed<Box<string[]>>(text)', 'boxed')).toBe('entity.name.function')
    expect(scopeOf('const ok = a < b && c > (d)', 'a')).not.toBe('entity.name.function')
  })

  it('colours [] after the type of the elements, not an empty array', () => {
    expect(scopeOf('let tags ?string[] = null', '[]')).toBe('punctuation.definition.type.array')
    expect(scopeOf('const data = byte[]("rook")', '[]')).toBe('punctuation.definition.type.array')
    expect(scopeOf('let rows Map<string, number>[]', '[]')).toBe(
      'punctuation.definition.type.array',
    )
    // The literal is two tokens, `[` and `]`: only the type is coloured as one.
    expect(scopesOf('let xs number[] = []', '[]')).toEqual(['punctuation.definition.type.array'])
  })
})

it('colours unknown as a type', () => {
  expect(scopeOf('const payload unknown = JSON.parse(text)', 'unknown')).toBe(
    'support.type.primitive',
  )
})
