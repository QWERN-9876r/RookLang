import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.ts';
import { get, runOnServer, serverErrors, serverJs, serverProject } from './server.ts';

describe('server component hooks', () => {
  const hooks = `
async func load(id number) string {
    return "user " + String(id)
}

hook useUser(id number) {
    const name = await load(id)
    defer console.log("closed", name)
    let visits = 0
    return { name, visits }
}

hook useProfile(id number) {
    const user = useUser(id)
    return { name: user.name, visits: user.visits }
}

comp Profile(id number) {
    const first = useProfile(id)
    const second = useUser(id + 1)
    first.visits++
    return <p>{first.name}: {first.visits}, {second.name}: {second.visits}</p>
}

console.log(<Profile id={1} />)
console.log(<Profile id={3} />)
`;

  it('inlines async hooks into the component function', () => {
    const code = serverJs(hooks);

    expect(code).toContain('async function $$Profile');
    expect(code).toMatch(/const \$\$hook[\w$]+\$id = id;/);
    expect(code).toMatch(/await load\(\$\$hook[\w$]+\$id\)/);
    expect(code).not.toMatch(/function (useUser|useProfile)\(/);
  });

  it('keeps locals per invocation and cleans up in the component defer stack', async () => {
    expect(await runOnServer(hooks)).toEqual([
      'closed user 2',
      'closed user 1',
      '<p>user 1: 1, user 2: 0</p>',
      'closed user 4',
      'closed user 3',
      '<p>user 3: 1, user 4: 0</p>',
    ]);
  });

  it('renders Content returned by a hook at the point where the component uses it', async () => {
    expect(
      await runOnServer(`
hook useSlot(slot Content) {
    return { slot }
}

comp Panel(children Content) {
    const content = useSlot(children)
    return <article>{content.slot}</article>
}

console.log(<Panel><em>child</em></Panel>)
`),
    ).toEqual(['<article><em>child</em></article>']);
  });

  it('runs a server component with a local hook when imported by another module', async () => {
    const dir = serverProject();
    const routes = {
      row: `
async func load() string {
    return "from a hook"
}

hook useLabel() {
    const label = await load()
    return { label }
}

export comp Row() {
    const item = useLabel()
    return <p>{item.label}</p>
}
`,
      app: `
import { handler } from "rooklang/server"
import { Row } from "./row.rk"

comp App(request Request) {
    return <main><Row /></main>
}

export const handle = handler(App)
`,
    };

    for (const [name, source] of Object.entries(routes)) {
      const filename = join(dir, `${name}.rk`);

      writeFileSync(filename, source);

      const { code, diagnostics } = compile(source, { filename });

      expect(diagnostics).toEqual([]);
      writeFileSync(join(dir, `${name}.js`), code);
    }

    const { handle } = (await import(join(dir, 'app.js'))) as {
      handle: (request: Request) => Promise<Response>;
    };
    const response = await handle(get('/'));

    expect(await response.text()).toBe('<main><p>from a hook</p></main>');
  });

  it('cleans up on error and skips hooks after an early return', async () => {
    expect(
      await runOnServer(`
async func fail() {
    throw new Error("failed")
}

hook useResource() {
    defer console.log("cleanup")
    await fail()
    return {}
}

comp Page(skip bool) Html {
    if skip {
        return <p>skipped</p>
    }
    const resource = useResource()
    return <p>ready</p>
}

console.log(<Page skip={true} />)
try {
    console.log(<Page skip={false} />)
} catch err {
    console.log(err.message)
}
`),
    ).toEqual(['<p>skipped</p>', 'cleanup', 'failed']);
  });

  it.each([
    ['state count = 0', 'state'],
    ['derived doubled = 2', 'derived'],
    ['ref box', 'ref'],
    ['mount {}', 'mount'],
    ['effect {}', 'effect'],
  ])('checks browser-specific declarations in unused hooks: %s', (statement, keyword) => {
    const messages = serverErrors(`hook usePage() {\n    ${statement}\n    return {}\n}`);

    expect(messages).toContainEqual(
      expect.stringContaining(`"${keyword}" has no meaning on the server`),
    );
  });
});
