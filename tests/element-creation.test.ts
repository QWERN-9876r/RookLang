import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';
import { mountJsWithDom, mountWithDom } from './fake-dom.ts';

function js(source: string): string {
  const { code, diagnostics } = compile(source);

  expect(diagnostics).toEqual([]);

  return code;
}

describe('element creation', () => {
  it('creates every element', () => {
    const code = js('document.body.append(<div id="app"><p>Hi</p></div>)');

    expect(code).toContain('const $$div1 = document.createElement("div");\n$$div1.id = "app";');
    expect(code).toContain('const $$p2 = document.createElement("p");');
    expect(code).not.toContain('rooklang/runtime');
  });

  it('sets properties and attributes before styles, listeners and spreads', () => {
    const code = js(
      `const label = "Close"
const note ?string = null
const extra = { title: "x" }
document.body.append(<button
    type="button"
    aria-label={label}
    disabled
    data-id="7"
    aria-describedby={note}
    style="color: red"
    onClick={console.log(1)}
    {...extra}
    id="after"
>x</button>)`,
    );

    expect(code).toContain(`const $$attributeValue2 = label;
const $$button1 = document.createElement("button");
$$button1.type = "button";
$$button1.disabled = true;
$$button1.setAttribute("aria-label", $$attributeValue2);
$$button1.setAttribute("data-id", "7");`);
    expect(code).toContain('if (note != null) $$button1.setAttribute("aria-describedby", note);');
    expect(code).toContain('$$button1.style.cssText = "color: red";');
    expect(code).toContain('$$button1.addEventListener("click"');
    // A spread may override what comes before it, and what comes after it overrides the spread.
    expect(code).toContain('Object.assign($$button1, extra);\n$$button1.id = "after";');
  });

  it('evaluates initial values in order before the custom element constructor runs', () => {
    const code = js(`let label = "original"
func read(name string) string {
    console.log(name)
    return label
}
const element = <order-probe aria-label={read("attribute")} id={read("property")} />
console.log(element.id, label)
document.body.append(element)
`);
    const { body, output } = mountJsWithDom(`
class Probe extends HTMLElement {
  constructor() {
    super();
    label = "changed";
    console.log("create");
  }
}
customElements.define("order-probe", Probe);
${code}`);

    expect(output).toEqual(['property', 'attribute', 'create', 'original changed']);
    expect(body.find('order-probe').attributes.get('aria-label')).toBe('original');
  });

  it('creates nodes with the browser document when a local variable shadows it', () => {
    const code = js(`func makeItem(document string) HTMLElement {
    console.log(document)
    return <p />
}
console.log(makeItem("local").tagName)
`);
    const { output } = mountJsWithDom(`const globalThis = { document };\n${code}`);

    expect(output).toEqual(['local', 'p']);
  });

  it('creates SVG elements with their attributes', () => {
    const code = js('document.body.append(<svg viewBox="0 0 8 8"><path d="M0 0" /></svg>)');

    expect(code).toContain('const $$svg1 = $$svgElement("svg", { viewBox: "0 0 8 8" });');
    expect(code).toContain('const $$path2 = $$svgElement("path", { d: "M0 0" });');
    expect(code).toContain('import { $$svgElement } from "rooklang/runtime";');
  });

  it('creates the element of a ref with its constant attributes', () => {
    const code = js(
      `comp Search(hint string) {
    ref input
    input.focus()
    return <label>Find <input ref={input} type="search" class="field" placeholder={hint} /></label>
}
document.body.append(<Search hint="Fruit" />)`,
    );

    expect(code).toContain(
      'const input = document.createElement("input");\n  input.type = "search";\n  input.className = "field";\n  input.focus();',
    );
    expect(code).toContain('input.placeholder = hint;');
  });

  it('updates properties and attributes of elements created directly', () => {
    const source = `comp Panel(title string, ...attrs) {
    state open = false
    state count = 0
    style {
        .panel { padding: 4px; }
    }
    return <section class="panel" aria-label={title} {...attrs}>
        <h2 class={open ? "open" : "closed"} title={title} data-count={count}>{title}</h2>
        <button disabled={open} onClick={open = !open; count++}>Toggle</button>
        <svg viewBox="0 0 8 8"><path d={open ? "M0 0" : "M8 8"} /></svg>
        <p>{count}</p>
    </section>
}
document.body.append(<div id="app"><Panel title="A" class="wide" hidden /></div>)`;
    const { body } = mountWithDom(source);

    expect(js(source)).toContain('document.createElement("section")');
    expect(body.find('section').className).toMatch(/^panel rook-panel-\w+ wide$/);
    expect(body.find('h2').attributes.get('data-count')).toBe('0');
    body.find('button').click();
    expect(body.find('h2').attributes.get('data-count')).toBe('1');
    expect(body.find('h2').className).toMatch(/^open rook-panel-/);
    expect(body.find('button').disabled).toBe(true);
    expect(body.find('path').attributes.get('d')).toBe('M0 0');
    expect(body.find('p').firstChild?.data).toBe(1);
  });
});
