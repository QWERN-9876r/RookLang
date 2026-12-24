// A worker receives only the public handle. The owner can use its state directly.
// A non-enumerable symbol also keeps object spreads from copying the reference.
export const $$localChannel = Symbol('local channel')

// A single slot needs a separate occupancy bit because undefined is a valid message.
export class $$channelSlot {
  length = 0
  value

  push(value) {
    this.value = value
    this.length = 1
  }

  shift() {
    const value = this.value

    this.value = undefined
    this.length = 0

    return value
  }

  *[Symbol.iterator]() {
    if (this.length) yield this.value
  }
}
