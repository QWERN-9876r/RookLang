import { adjacent, cost, walkable } from './world.js'

export const PATH_BUDGET = 8192

// Integer costs allow a monotone bucket queue. The insertion and neighbor orders break ties.
export class Flow {
  constructor(target, cells, size) {
    this.cells = cells
    this.size = size
    this.next = new Int32Array(cells.length).fill(-1)
    this.distance = new Int32Array(cells.length).fill(-1)
    this.settled = new Uint8Array(cells.length)
    this.buckets = [[target]]
    this.distance[target] = 0
    this.cursor = 0
    this.offset = 0
    this.pending = 1
  }

  work(budget) {
    let count = 0

    while (this.pending && count < budget) {
      const bucket = this.buckets[this.cursor]

      if (!bucket || this.offset >= bucket.length) {
        this.cursor++
        this.offset = 0
        continue
      }

      const pos = bucket[this.offset++]

      this.pending--
      count++
      if (this.settled[pos]) continue
      this.settled[pos] = 1
      for (const from of adjacent(pos, this.size)) {
        const step = cost(this.cells[from], this.cells[pos])
        const total = this.cursor + step

        if (!step || (this.distance[from] !== -1 && total >= this.distance[from])) continue
        this.distance[from] = total
        this.next[from] = pos
        ;(this.buckets[total] ??= []).push(from)
        this.pending++
      }
    }

    return count
  }

  step(pos) {
    if (this.settled[pos]) return this.next[pos]
    // Flooding can strand a unit on a water cell. It can leave via an adjacent dry cell.
    if (!walkable(this.cells[pos])) {
      const shore = adjacent(pos, this.size).find((cell) => this.settled[cell])

      if (shore !== undefined) return shore
    }

    return this.pending ? -2 : -1
  }
}
