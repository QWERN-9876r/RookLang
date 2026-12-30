import type { Texture } from 'pixi.js'
import { $$Piece as dom } from '../../rook-demo/dom.rk'
import { $$Piece as chess } from '../../rook-demo/custom.rk'
import { demos } from 'virtual:rook-demo'

export function sample(index: number) {
  return demos[index]!
}

export function board(
  host: HTMLElement,
  label: string,
  failure: string,
  move: (n: number) => void,
) {
  const game = { image: '', show, clear }
  let generation = 0
  let dispose = () => {}

  function clear() {
    generation++
    dispose()
    dispose = () => {}

    host.inert = false
    host.replaceChildren()
  }

  async function show(index: number, step: number) {
    generation++

    const current = generation

    if (index !== 1) {
      clear()

      const button =
        index === 0 ? dom(step, move, game.image)[0] : chess(step, move, game.image)[0].button

      button.setAttribute('aria-label', label)
      host.append(button)

      return
    }

    host.inert = true
    try {
      const [{ Application, Assets, FederatedPointerEvent }, { $$Piece }] = await Promise.all([
        import('pixi.js'),
        import('../../rook-demo/pixi.rk'),
      ])
      const texture = await Assets.load<Texture>(game.image)

      if (current !== generation) return

      const app = new Application()

      await app.init({
        width: 320,
        height: 96,
        resolution: 2,
        autoDensity: true,
        backgroundAlpha: 0,
        preference: 'webgl',
      })
      if (current !== generation) {
        app.destroy()

        return
      }

      dispose()
      dispose = () => app.destroy(false, { children: true })

      const [piece] = $$Piece(step, move, texture)

      piece.cursor = 'pointer'
      app.stage.addChild(piece)

      const canvas = app.canvas

      canvas.tabIndex = 0
      canvas.setAttribute('role', 'button')
      canvas.setAttribute('aria-label', label)
      canvas.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          piece.emit('pointertap', new FederatedPointerEvent(app.renderer.events.rootBoundary))
        }
      }

      app.render()
      host.inert = false
      host.replaceChildren(canvas)
    } catch {
      if (current === generation) {
        clear()
        host.textContent = failure
      }
    }
  }

  return game
}
