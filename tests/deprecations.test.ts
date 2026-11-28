import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';
import { parse } from '../src/parser/parser.ts';

const decorated = 'dec a() { public const value = 1 }\n@a\ncomp B() { return <p>{@a.value}</p> }';

describe('deprecated forms', () => {
  it.each([
    ['let xs []string = []', 'let xs string[] = []', 'deprecated-prefix-array'],
    ['const data = []byte("rook")', 'const data = byte[]("rook")', 'deprecated-prefix-array'],
    ['const xs = make([]float64, 2)', 'const xs = make(float64[], 2)', 'deprecated-prefix-array'],
    ['let xs [][]number = []', 'let xs number[][] = []', 'deprecated-prefix-array'],
    ['let xs []?string[] = []', 'let xs (?string[])[] = []', 'deprecated-prefix-array'],
    ['let xs []func() number = []', 'let xs (func() number)[] = []', 'deprecated-prefix-array'],
    [
      'let xs [](string | number) = []',
      'let xs (string | number)[] = []',
      'deprecated-prefix-array',
    ],
    [
      'comp A() { mount(){ console.log("mounted") }; return <p /> }',
      'comp A() { mount { console.log("mounted") }; return <p /> }',
      'deprecated-mount-parentheses',
    ],
    [decorated.replace('@a.value', 'get(@a.value)'), decorated, 'deprecated-decorator-get'],
  ])('compiles %s and offers an equivalent replacement', (old, replacement, code) => {
    const actual = compile(old, { markup: true });
    const expected = compile(replacement, { markup: true });
    const warning = actual.warnings.find((warning) => warning.code === code);

    expect(actual.diagnostics).toEqual([]);
    expect(expected.diagnostics).toEqual([]);
    expect(expected.warnings).toEqual([]);
    expect(actual.code).toBe(expected.code);
    expect(warning?.tags).toEqual(['deprecated']);
    expect(warning?.fix).toBeDefined();

    const { start, end, text } = warning!.fix!.edit;

    expect(old.slice(0, start) + text + old.slice(end)).toBe(replacement);
  });

  it('keeps warning with type checks disabled and declines a fix that would remove a comment', () => {
    const source = 'let xs [] /* element */ string = []';
    const result = compile(source, { typeCheck: false });

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain('/* element */');
    expect(result.warnings[0]?.code).toBe('deprecated-prefix-array');
    expect(result.warnings[0]?.fix).toBeUndefined();
  });

  it('drops warnings from speculative type arguments before parsing the same tokens as a comparison', () => {
    const result = parse('const result = f < []byte("rook")');

    expect(result.diagnostics).toEqual([]);
    expect(result.warnings.map(({ code }) => code)).toEqual(['deprecated-prefix-array']);
  });
});
