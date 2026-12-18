const prices = { guava: 3, lychee: 7 }

prices['papaya'] = 4
delete prices.lychee

const format = (name) => `${name}: €${prices[name]}`

for (const name of Object.keys(prices)) {
  console.log(format(name))
}

const saved = JSON.parse(`{ "guava": 5 }`)

console.log('saved:', saved['guava'])

const moves = {
  rook: (x, y) => [
    [x + 1, y],
    [x - 1, y],
  ],
}

function movesFor(kind, x, y) {
  const move = moves[kind]

  if (move != null) {
    return move(x, y)
  }

  return null
}

console.log('moves:', movesFor('rook', 4, 4), movesFor('pawn', 4, 4))
