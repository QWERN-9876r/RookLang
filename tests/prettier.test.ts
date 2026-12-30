import * as prettier from 'prettier'
import { describe, expect, it } from 'vitest'
import rookPrettier from '../src/prettier.ts'

describe('Prettier plugin', () => {
  it('keeps the braces of quote splices adjacent to the dollar sign', async () => {
    const source = 'const n = comptime { return quote { $ { 1+2 } } }'
    const result = await prettier.format(source, { filepath: 'app.rk', plugins: [rookPrettier] })

    expect(result).toContain('quote { ${1 + 2} }')
  })

  it('recognizes and formats Rook files with JavaScript-style indentation', async () => {
    const source = 'func main(){\nconsole.log(1+2)\n}'
    const info = await prettier.getFileInfo('app.rk', { plugins: [rookPrettier] })
    const support = await prettier.getSupportInfo({ plugins: [rookPrettier] })
    const formatted = await prettier.format(source, {
      filepath: 'app.rk',
      plugins: [rookPrettier],
    })

    expect(info.inferredParser).toBe('rook')
    expect(support.languages.find(({ name }) => name === 'Rook')?.vscodeLanguageIds).toContain(
      'rook',
    )
    expect(formatted).toBe('func main() {\n  console.log(1 + 2)\n}\n')
  })

  it('uses the configured tab width and indentation style', async () => {
    const formatted = await prettier.format('func main(){\nconsole.log(1)\n}', {
      filepath: 'app.rk',
      plugins: [rookPrettier],
      tabWidth: 3,
      useTabs: true,
    })

    expect(formatted).toBe('func main() {\n\tconsole.log(1)\n}\n')
  })

  it('uses JavaScript and JSX quote options', async () => {
    const formatted = await prettier.format(
      `const a = "sm"\nconst b = 'lg'\ncomp App() {\n    return <button title="sm" />\n}`,
      {
        filepath: 'app.rk',
        plugins: [rookPrettier],
        singleQuote: true,
        jsxSingleQuote: true,
      },
    )

    expect(formatted).toBe(
      `const a = 'sm'\nconst b = 'lg'\ncomp App() {\n  return <button title='sm' />\n}\n`,
    )
  })

  it('formats markup expressions without adding JSX whitespace', async () => {
    const source = `comp App() {
    return <button class={ styles.button } {... attrs}>
        { icon != null ? <Icon name={ icon } /> : null}
        { children}
    </button>
}`
    const formatted = await prettier.format(source, {
      filepath: 'app.rk',
      plugins: [rookPrettier],
    })

    expect(formatted).toBe(`comp App() {
  return <button class={styles.button} {...attrs}>
    {icon != null ? <Icon name={icon} /> : null}
    {children}
  </button>
}
`)
  })

  it('reports Rook syntax errors', async () => {
    await expect(
      prettier.format('func main( {', { filepath: 'app.rk', plugins: [rookPrettier] }),
    ).rejects.toThrow('expected')
  })
})
