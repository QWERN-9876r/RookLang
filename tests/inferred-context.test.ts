import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';
import { mountJsWithDom, mountWithDom } from './fake-dom.ts';

describe('inferred decorator context', () => {
  it('passes reactive context through a decorator argument and a named component', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
dec caption(public text string) {}
@caption(@theme.label)
comp Caption() {
    return <span>{@caption.text}</span>
}
comp Bridge() {
    return <Caption />
}
@theme(label)
comp Branch(label string) {
    return <Bridge />
}
comp App() {
    state label = "light"
    return <section><button onClick={label = "dark"}>Change</button><Branch label={label} /></section>
}
document.body.append(<App />)
`);

    expect(String(body.find('span'))).toBe('<span>light</span>');
    body.find('button').click();
    expect(String(body.find('span'))).toBe('<span>dark</span>');
  });

  it('finds context used in includes arguments, wrappers and expanded hooks', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
dec title(public text string) {}
dec framed() includes title(@theme.label) {
    return (content Element) => <section title={@title.text}>{content}</section>
}
hook useTheme() {
    derived label = @theme.label
    return { label }
}
@framed
comp Caption() {
    const theme = useTheme()
    return <span>{theme.label}</span>
}
@theme("hello")
comp App() {
    return <Caption />
}
document.body.append(<App />)
`);

    expect(body.find('section').title).toBe('hello');
    expect(String(body.find('span'))).toBe('<span>hello</span>');
  });

  it('publishes an included decorator to a component below', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
dec wrapper() includes theme("included") {}
comp Caption() {
    return <span>{@theme.label}</span>
}
@wrapper
comp App() {
    return <Caption />
}
document.body.append(<App />)
`);

    expect(String(body.find('span'))).toBe('<span>included</span>');
  });

  it('preserves explicit requirements for dynamic components', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
comp Caption() {
    return <span>{@theme.label}</span>
}
comp Dynamic(Child comp()) needs theme {
    return <Child />
}
@theme("forwarded")
comp App() {
    return <Dynamic Child={Caption} />
}
document.body.append(<App />)
`);

    expect(String(body.find('span'))).toBe('<span>forwarded</span>');
  });

  it('lowers inferred context even with type checking disabled', () => {
    const { code, diagnostics } = compile(
      `dec theme(public label string) {}
comp Caption() {
    return <span>{@theme.label}</span>
}
@theme("direct")
comp App() {
    return <Caption />
}
document.body.append(<App />)
`,
      { typeCheck: false, runtime: 'inline' },
    );

    expect(diagnostics).toEqual([]);
    expect(String(mountJsWithDom(code).body.find('span'))).toBe('<span>direct</span>');
  });

  it('keeps a shadowing component value out of the static context graph', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
comp Caption() {
    return <span>{@theme.label}</span>
}
comp Plain() {
    return <span>plain</span>
}
comp Relay(Caption comp()) {
    return <Caption />
}
document.body.append(<Relay Caption={Plain} />)
`);

    expect(String(body.find('span'))).toBe('<span>plain</span>');
  });
});
