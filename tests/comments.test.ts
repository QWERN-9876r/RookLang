import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';

describe('comments in JavaScript', () => {
  it('keeps file, block, inline and trailing comments next to their code', () => {
    const source = `// File header
func answer() number {
    /* Explain the result
       and keep the indentation. */
    return 42 // same line
    // End of the function
}
// End of the file`;
    const result = compile(source);

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toBe(`// File header
function answer() {
  /* Explain the result
     and keep the indentation. */
  return 42; // same line
  // End of the function
}
// End of the file
`);
  });

  it('keeps the comment of an erased declaration and a file with only a comment', () => {
    expect(compile('// About Item\ninterface Item { name string }').code).toBe('// About Item\n');
    expect(compile('/* Just a comment */').code).toBe('/* Just a comment */\n');
  });

  it('keeps worker comments for declarations emitted in the worker', () => {
    const source = `// Header
// Runs off the main thread
func answer() number {
    // Worker body
    return 42
}

// Runs on the main thread
const job = go answer()
console.log(await job)`;
    const result = compile(source);

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain('// Runs on the main thread');
    expect(result.worker).toContain('// Worker body\n  return 42;');
    expect(result.worker).not.toContain('Runs on the main thread');
  });

  it('keeps comments in a function literal after lifting its body into the worker', () => {
    const source = `// File header
const local = 3
// Dispatch work
const result = await go func(n number) number {
    // In the worker
    return n * 2 // Worker result
}(local)
console.log(result) // In the caller`;
    const result = compile(source);

    expect(result.diagnostics).toEqual([]);
    expect(result.worker).toMatch(/^\/\/ File header\n/);
    expect(result.worker).toContain(
      'function $$goroutine0(n) {\n  // In the worker\n  return n * 2; // Worker result\n}',
    );
    expect(result.worker).not.toMatch(/Dispatch work|In the caller/);
    expect(result.code).toContain('console.log(result); // In the caller');
  });

  it('keeps comment text from becoming executable or overriding the generated source map', () => {
    const result = compile(
      '// Still a Rook comment\u2028doNotRun();\nconst x = 1\n//# sourceMappingURL=wrong.map',
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.code).toBe(
      '// Still a Rook comment\\u2028doNotRun();\nconst x = 1;\n// # sourceMappingURL=wrong.map\n',
    );
  });
});
