import { rook } from 'rooklang/bun'

for (const [entry, target] of [
  ['client.rk', 'browser'],
  ['server.mjs', 'bun'],
]) {
  await Bun.build({
    entrypoints: [entry],
    outdir: './dist',
    target,
    plugins: [rook({ markup: true })],
  })
}

await Bun.write('./dist/index.html', Bun.file('./index.html'))
