globalThis.onmessage = ({ data: { from, to, pixels } }) => {
  let total = 0

  if (pixels) {
    for (let i = from; i < to; i++) pixels[i] = (i * 17 + 11) % 256
  } else {
    for (let i = from; i < to; i++) total += (i * i) % 8191
  }

  globalThis.postMessage(total)
}
