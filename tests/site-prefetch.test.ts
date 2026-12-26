import { describe, expect, it } from 'vitest'
import { prefetchTarget } from '../site/src/layout/prefetch-target.ts'

// Which links of the site are worth warming on hover: internal pages other than the page shown
// and the sections that the guide and the examples switch in the same document.

const here = 'https://rooklang.tech/'

describe('page prefetch targets', () => {
  it('warms internal pages and drops the hash', () => {
    expect(prefetchTarget('/docs/', here)).toBe('https://rooklang.tech/docs/')
    expect(prefetchTarget('/docs/channels/#example', here)).toBe(
      'https://rooklang.tech/docs/channels/',
    )
    expect(prefetchTarget('ru/playground/', here)).toBe('https://rooklang.tech/ru/playground/')
    expect(prefetchTarget('/examples/orders/index.html', here)).toBe(
      'https://rooklang.tech/examples/orders/index.html',
    )
  })

  it('does not warm the page shown, other sites or files', () => {
    expect(prefetchTarget('/', here)).toBeNull()
    expect(prefetchTarget('/#features', here)).toBeNull()
    expect(prefetchTarget(here, here)).toBeNull()
    expect(prefetchTarget('https://github.com/QWERN-9876r/RookLang', here)).toBeNull()
    expect(prefetchTarget('mailto:hello@example.com', here)).toBeNull()
    expect(prefetchTarget('/llms.txt', here)).toBeNull()
    expect(prefetchTarget('/reference/language/index.md', here)).toBeNull()
    expect(prefetchTarget('/assets/page.css', here)).toBeNull()
    expect(prefetchTarget('javascript:void(0)', here)).toBeNull()
  })

  it('does not warm the sections of the guide or the examples of the current folder', () => {
    const docs = 'https://rooklang.tech/docs/intro/'
    const examples = 'https://rooklang.tech/examples/orders/'
    const ruExamples = 'https://rooklang.tech/ru/examples/orders/'

    expect(prefetchTarget('/docs/channels/', docs)).toBeNull()
    expect(prefetchTarget('../channels/#next', docs)).toBeNull()
    expect(prefetchTarget('/examples/search/', examples)).toBeNull()
    expect(prefetchTarget('/ru/examples/search/', ruExamples)).toBeNull()
    expect(prefetchTarget('/docs/', docs)).toBe('https://rooklang.tech/docs/')
    expect(prefetchTarget('/examples/', examples)).toBe('https://rooklang.tech/examples/')
    expect(prefetchTarget('/docs/channels/', here)).toBe('https://rooklang.tech/docs/channels/')
    expect(prefetchTarget('/examples/orders/', examples)).toBeNull()
    expect(prefetchTarget('/ru/docs/channels/', ruExamples)).toBe(
      'https://rooklang.tech/ru/docs/channels/',
    )
  })

  it('skips links from an index to its own sections, including under a deployment prefix', () => {
    const docs = 'https://example.org/RookLang/ru/docs/index.html'
    const examples = 'https://example.org/RookLang/examples/'

    expect(prefetchTarget('./intro/', docs)).toBeNull()
    expect(prefetchTarget('./map-editor/', examples)).toBeNull()
    expect(prefetchTarget('../examples/search/', docs)).toBe(
      'https://example.org/RookLang/ru/examples/search/',
    )
    expect(prefetchTarget('../docs/', examples)).toBe('https://example.org/RookLang/docs/')
  })
})
