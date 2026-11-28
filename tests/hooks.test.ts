import { beforeAll, describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';
import { parse } from '../src/parser/parser.ts';
import { mountWithDom } from './fake-dom.ts';
import { loadGrammar, scopeOf } from './textmate.ts';

const counter = `hook useCounter(initial number) {
    state count = initial
    derived doubled = count * 2

    func reset() {
        count = initial
    }

    return { count, doubled, reset }
}
`;

describe('component hooks', () => {
  it('parses a contextual hook declaration', () => {
    const { program, diagnostics } = parse(counter, { preserveHooks: true });

    expect(diagnostics).toEqual([]);
    expect(program.body[0]).toMatchObject({
      kind: 'HookDeclaration',
      name: { name: 'useCounter' },
    });
    expect(compile('const hook = 1\nconsole.log(hook)').diagnostics).toEqual([]);
  });

  it('uses local state and updates markup, with live arguments and independent instances', () => {
    const source = `${counter}
comp Dashboard(initial number) {
    const a = useCounter(initial)
    const b = useCounter(initial + 10)

    return <section>
        <button id="a" onClick={a.count++}>{a.count}</button>
        <span>{a.doubled}</span>
        <button id="reset" onClick={a.reset()}>Reset</button>
        <button id="b" onClick={b.count++}>{b.count}</button>
    </section>
}
comp App() {
    state initial = 2
    return <main><button id="initial" onClick={initial++}>Change</button><Dashboard initial={initial} /></main>
}
document.body.append(<App />)
`;
    const { code } = compile(source);
    const { body } = mountWithDom(source);

    expect(code).toContain('$$hook1$a$count++');
    expect(code).not.toContain('useCounter(');
    expect(code).not.toContain('a.count');
    body.byId('a')!.click();
    body.byId('b')!.click();
    expect(String(body.find('span'))).toBe('<span>6</span>');
    body.byId('initial')!.click();
    body.byId('initial')!.click();
    expect(String(body.find('span'))).toBe('<span>6</span>');
    body.byId('reset')!.click();
    expect(String(body.find('span'))).toBe('<span>8</span>');
    expect(body.byId('b')!.firstChild?.data).toBe(13);
  });

  it('composes live hooks and runs effects and mounting in the component lifetime', async () => {
    const { body, output } = mountWithDom(`${counter}
hook useLogged(initial number) {
    const counter = useCounter(initial)
    derived value = counter.doubled + 1
    mount {
        console.log("mounted")
        defer console.log("unmounted")
    }
    effect {
        console.log("value", value)
        defer console.log("cleaned")
    }
    return { count: counter.count, value }
}
comp Row() {
    const logged = useLogged(2)
    return <button id="change" onClick={logged.count++}>{logged.value}</button>
}
comp App() {
    state shown = true
    return <main><button id="remove" onClick={shown = false}>Remove</button>{if shown { <Row /> }}</main>
}
document.body.append(<App />)
`);

    await Promise.resolve();
    expect(output).toEqual(['value 5', 'mounted']);
    body.byId('change')!.click();
    expect(output).toEqual(['value 5', 'mounted', 'cleaned', 'value 7']);
    expect(body.byId('change')!.firstChild?.data).toBe(7);
    body.byId('remove')!.click();
    expect(output.slice(-2)).toEqual(['unmounted', 'cleaned']);
  });

  it.each([
    ['const x = useCounter(0)', 'call the hook at the top level'],
    ['comp App() {\n    const x = useCounter("bad")\n    return <p>{x.count}</p>\n}', 'number'],
    ['comp App() {\n    const x = useCounter()\n    return <p />\n}', 'takes 1 positional'],
    [
      'comp App() {\n    const x = useCounter(0)\n    console.log(x)\n    return <p />\n}',
      'use a member of hook instance',
    ],
    [
      'comp App() {\n    const x = useCounter(0)\n    return <p>{x.missing}</p>\n}',
      'use a declared member',
    ],
    [
      'comp App() {\n    const x = useCounter(0)\n    return <p onClick={x.doubled++} />\n}',
      'it is derived',
    ],
  ])('reports invalid hook usage %#', (source, message) => {
    expect(
      compile(counter + source)
        .diagnostics.map((item) => item.message)
        .join('\n'),
    ).toContain(message);
  });

  it('checks the body of an unused hook', () => {
    const { diagnostics } = compile(`hook unused() {
    const value number = "bad"
    return { value }
}
`);

    expect(diagnostics.map((item) => item.message).join('\n')).toContain('number');
  });

  it('does not expand a recursive hook', () => {
    const { diagnostics } = compile(`hook recursive() {
    const inner = recursive()
    return {}
}
comp App() {
    const outer = recursive()
    return <p />
}
document.body.append(<App />)
`);

    expect(diagnostics.map((item) => item.message)).toContain(
      'hooks cannot call themselves, directly or through another hook',
    );
  });
});

describe('hook highlighting', () => {
  beforeAll(loadGrammar);

  it('colours contextual hook declarations', () => {
    const source = 'hook useCounter(initial number) {';

    expect(scopeOf(source, 'hook')).toBe('storage.type.hook');
    expect(scopeOf(source, 'useCounter')).toBe('entity.name.function.hook');
    expect(scopeOf('const hook = 1', 'hook')).toBe('variable.other.readwrite');
  });
});
