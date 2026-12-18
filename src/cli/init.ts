import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

interface Versions {
  version: string
  devDependencies: Record<string, string>
  dependencies: Record<string, string>
}

export class InitConflict extends Error {}

export function initProject(directory: string, rook: Versions): void {
  const root = resolve(directory)
  const name =
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 214) || 'rook-app'
  const files: Record<string, string> = {
    'package.json':
      JSON.stringify(
        {
          name,
          private: true,
          type: 'module',
          engines: { node: '>=24' },
          rook: { markup: true },
          scripts: {
            dev: 'vite',
            build: 'vite build',
            preview: 'vite preview',
            check: 'rook check src',
            test: 'vitest run',
          },
          devDependencies: {
            rooklang: `^${rook.version}`,
            typescript: rook.dependencies.typescript,
            vite: rook.devDependencies.vite,
            vitest: rook.devDependencies.vitest,
          },
        },
        null,
        2,
      ) + '\n',
    'vite.config.ts': `import { defaultInclude, defineConfig } from 'vitest/config';
import { rook } from 'rooklang/vite';

export default defineConfig({
  plugins: [rook()],
  build: { target: 'esnext' },
  test: { include: [...defaultInclude, '**/*.{test,spec}.rk'] },
});
`,
    'tsconfig.json':
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ESNext',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            allowArbitraryExtensions: true,
            rootDirs: ['src', 'dist/src'],
            strict: true,
            noEmit: true,
          },
          include: ['src'],
        },
        null,
        2,
      ) + '\n',
    'index.html': `<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#000000" />
  <title>Rook counter</title>
  <div id="app"></div>
  <script type="module" src="/src/main.rk"></script>
</html>
`,
    'src/main.rk': `import { Counter } from "./counter.rk"
import "./main.css"

comp App() {
    const counter = Counter()

    return <main class="page">
        <div class="app">
            <header class="header">
                <a class="brand" href="https://rooklang.tech/" aria-label="Rook documentation">
                    <svg class="logo" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 3h4v3h3V3h3v3h3V3h4v7h-2v9h-2v2H7v-2H5v-9H3V6h1z" />
                    </svg>
                    <span>Rook</span>
                    <span class="docs">Documentation <span aria-hidden="true">↗</span></span>
                </a>
            </header>
            <section class="card">
                <p class="eyebrow">Your first Rook app</p>
                <h1>Counter</h1>
                <p class="description">Click the button to see Rook state in action.</p>
                <button class="counter" type="button" onClick={counter.increment()}>
                    <span class="count">{counter.count}</span>
                    <span class="clicks">clicks</span>
                </button>
            </section>
            <footer class="footer">Built with Rook</footer>
        </div>
    </main>
}

document.getElementById("app")?.append(<App />)
`,
    'src/main.css': `:root {
  color-scheme: dark;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #ededed;
  background: #000;
  font-synthesis: none;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

* {
  box-sizing: border-box;
}

body {
  min-width: 320px;
  min-height: 100vh;
  margin: 0;
}

.page {
  display: grid;
  min-height: 100vh;
  padding: 32px 24px;
  place-items: center;
  background:
    radial-gradient(ellipse at 50% 35%, rgb(245 158 42 / 7%), transparent 48%),
    #000;
}

.app {
  width: min(100%, 560px);
}

.header {
  margin-bottom: 20px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: #ededed;
  font-size: 1rem;
  font-weight: 600;
  text-decoration: none;
}

.brand:hover {
  color: #ffb84d;
}

.logo {
  width: 26px;
  height: 26px;
  fill: #f59e2a;
}

.docs {
  margin-left: 6px;
  color: #a1a1a1;
  font-size: 0.875rem;
  font-weight: 400;
}

.card {
  padding: clamp(24px, 6vw, 40px);
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: 12px;
  background: linear-gradient(180deg, #0f0f0f, #0a0a0a);
  box-shadow: 0 24px 80px rgb(0 0 0 / 45%);
}

.eyebrow {
  margin: 0 0 10px;
  color: #ffb84d;
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

h1 {
  margin: 0;
  font-size: clamp(2rem, 8vw, 3rem);
  letter-spacing: -0.06em;
}

.description {
  margin: 12px 0 28px;
  color: #a1a1a1;
  line-height: 1.6;
}

.counter {
  display: flex;
  width: 100%;
  min-height: 112px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border: 1px solid rgb(245 158 42 / 40%);
  border-radius: 8px;
  background: rgb(245 158 42 / 12%);
  color: #ffb84d;
  cursor: pointer;
  font: inherit;
  transition:
    background 150ms,
    border-color 150ms,
    transform 150ms;
}

.counter:hover {
  border-color: #f59e2a;
  background: rgb(245 158 42 / 20%);
}

.counter:active {
  transform: scale(0.99);
}

.counter:focus-visible,
.brand:focus-visible {
  outline: 2px solid #f59e2a;
  outline-offset: 4px;
}

.count {
  font-size: 2.5rem;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1.1;
}

.clicks {
  color: #a1a1a1;
  font-size: 0.8125rem;
}

.footer {
  margin-top: 16px;
  color: #6e6e6e;
  font-size: 0.75rem;
  text-align: center;
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
  }
}
`,
    'src/counter.rk': `export store Counter() {
    public state count = 0

    public func increment() {
        count++
    }
}
`,
    'src/counter.test.rk': `import { expect, it } from "vitest"
import { Counter } from "./counter.rk"

it("increments the count on each call", () => {
    const counter = Counter()

    expect(counter.count).toBe(0)
    counter.increment()
    counter.increment()
    expect(counter.count).toBe(2)
})
`,
    '.vscode/extensions.json': '{ "recommendations": ["Qwern9876r.rooklang"] }\n',
    '.vscode/settings.json': '{ "[rook]": { "editor.defaultFormatter": "Qwern9876r.rooklang" } }\n',
    '.gitignore': 'node_modules/\ndist/\n',
  }

  for (const path of Object.keys(files)) {
    const output = join(root, path)

    if (existsSync(output)) throw new InitConflict(`cannot initialize: ${output} already exists`)
  }

  for (const [path, content] of Object.entries(files)) {
    const output = join(root, path)

    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, content, { flag: 'wx' })
  }
}
