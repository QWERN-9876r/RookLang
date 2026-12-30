declare module 'virtual:rook-demo' {
  export const demos: { rook: string; js: string; decorator: string }[]
}

declare module '*rook-demo/dom.rk' {
  export function $$Piece(
    start: number,
    move: (n: number) => void,
    image: string,
  ): [HTMLButtonElement, unknown]
}
declare module '*rook-demo/custom.rk' {
  export function $$Piece(
    start: number,
    move: (n: number) => void,
    image: string,
  ): [{ button: HTMLButtonElement }, unknown]
}
declare module '*rook-demo/pixi.rk' {
  import type { Texture, Sprite } from 'pixi.js'

  export function $$Piece(
    start: number,
    move: (n: number) => void,
    image: Texture,
  ): [Sprite, unknown]
}
