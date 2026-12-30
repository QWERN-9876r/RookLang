import assert from 'node:assert/strict'
import { build } from 'vite'
import { rook } from '../src/integrations/vite.ts'
import { openTab } from './chrome.ts'

// Keep the probe outside the application. The real Pixi renderer, event system and ticker run in Chrome.
const entry = 'virtual:pixi-check'
const bundle = await build({
  configFile: false,
  logLevel: 'error',
  plugins: [
    rook({ profile: false, declarations: false }),
    {
      name: 'pixi-check',
      resolveId(id) {
        return id === entry ? '\0' + entry : null
      },
      load(id) {
        if (id !== '\0' + entry) return

        return `
          import { Application, Texture } from 'pixi.js'
          import { $$owned } from 'rooklang/runtime'
          import { $$Board } from '/examples/pixi.rk'
          import { $$Sprites } from '/tests/fixtures/pixi-sprites.rk'
          const init = Application.prototype.init
          const destroy = Application.prototype.destroy
          const probe = window.probe = { destroyed: 0, ready: 0 }
          Application.prototype.init = async function(options) {
            probe.app = this
            await init.call(this, options)
            probe.ready++
            if (probe.wait) await probe.wait
          }
          Application.prototype.destroy = function(...args) {
            probe.destroyed++
            return destroy.apply(this, args)
          }
          probe.sharedTexture = () => {
            const texture = Texture.from(document.createElement('canvas'))
            const [group, dispose] = $$owned(() => $$Sprites(texture)[0])
            const [one, two] = group.children
            const shared = one.texture === texture && two.texture === texture
            dispose()
            const retained = !texture.destroyed && !texture.source.destroyed
            texture.destroy(true)
            return shared && retained && one.destroyed && two.destroyed
          }
          probe.mount = () => {
            const [board, dispose] = $$owned(() => $$Board()[0])
            document.body.replaceChildren(board)
            probe.dispose = () => {
              dispose()
              document.body.replaceChildren()
            }
          }
        `
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    rollupOptions: { input: entry, output: { format: 'iife' } },
  },
})

if (Array.isArray(bundle) || !('output' in bundle)) throw new Error('expected one browser bundle')

const script = bundle.output.find((item) => item.type === 'chunk')

if (!script) throw new Error('missing browser bundle')

const tab = await openTab()

try {
  await tab.open('about:blank')
  await tab.evaluate(script.code + '\ntrue')

  const result = await tab.evaluate<unknown>(`(async () => {
    const wait = async (condition) => {
      for (let i = 0; i < 300; i++) {
        if (condition()) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error('timeout waiting for the Pixi scene')
    }
    const { probe } = window
    probe.mount()
    await wait(() => probe.app?.stage?.children.length)
    const { app } = probe
    const canvas = document.querySelector('canvas')
    const group = app.stage.children[0]
    const label = group.children[0]
    function draw() {
      app.render()
      return canvas.toDataURL()
    }
    const before = draw()
    const initial = label.text
    const rect = canvas.getBoundingClientRect()
    for (const type of ['pointerdown', 'pointerup']) {
      canvas.dispatchEvent(new PointerEvent(type, {
        clientX: rect.left + label.x + 5, clientY: rect.top + label.y + 10,
        pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true,
        button: 0, buttons: type === 'pointerdown' ? 1 : 0,
      }))
    }
    const painted = before !== draw()
    const scene = {
      canvas: canvas === app.canvas, initial, current: label.text, painted,
      size: label.style.fontSize, sameLabel: group.children[0] === label,
    }
    probe.dispose()
    probe.dispose()
    const released = label.destroyed && group.destroyed && app.renderer === null && app.stage === null
    const listenersRemoved = label.listenerCount('pointertap') === 0
    let resume
    probe.wait = new Promise(resolve => { resume = resolve })
    probe.mount()
    await wait(() => probe.ready === 2)
    const pending = probe.app
    probe.dispose()
    resume()
    await wait(() => probe.destroyed === 2)
    return {
      ...scene, released, listenersRemoved, sharedTexture: probe.sharedTexture(),
      pendingReleased: pending.renderer === null, destroyed: probe.destroyed,
    }
  })()`)

  assert.deepEqual(result, {
    canvas: true,
    initial: '0',
    current: '1',
    painted: true,
    size: 32,
    sameLabel: true,
    released: true,
    listenersRemoved: true,
    sharedTexture: true,
    pendingReleased: true,
    destroyed: 2,
  })
  console.log('PixiJS scene verified in Chrome', result)
} finally {
  await tab.close()
}
