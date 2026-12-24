import { $$rookError } from './errors.js'

// The local read/write lock. Waiting acquisitions queue in order and a batch of
// consecutive readers can acquire together.
export class $$rwMutex {
  #writer = false
  #readers = 0
  #waiting = []
  #shared = null
  #read
  #write

  get read() {
    return (this.#read ??= new $$mutexView(this, false))
  }

  get write() {
    return (this.#write ??= new $$mutexView(this, true))
  }

  $$checkShareable() {
    if (this.#shared) throw new $$rookError('rwMutex already belongs to a shared structure')
    if (this.#writer || this.#readers || this.#waiting.length) {
      throw new $$rookError('release the local rwMutex before sharing its structure')
    }
  }

  $$attach(state) {
    this.$$checkShareable()
    this.#shared = state
  }

  // An admission hint only. The worker still competes for and owns
  // the real lock. Bound the delay so dispatch never depends on a wake.
  $$admission(read) {
    if (!this.#shared || typeof Atomics.waitAsync !== 'function') return

    const state = Atomics.load(this.#shared, 0)

    if (read ? state >= 0 : state === 0) return

    const wait = Atomics.waitAsync(this.#shared, 0, state, 8)

    if (!wait.async) return

    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 8)

      wait.value.then(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  mute() {
    this.#lock(true)
  }

  readMute() {
    this.#lock(false)
  }

  muteAsync() {
    return this.#wait(true)
  }

  readMuteAsync() {
    return this.#wait(false)
  }

  unmute() {
    if (!this.#writer) throw new $$rookError('rwMutex has no write lock to release')
    this.#writer = false
    if (this.#shared) {
      Atomics.store(this.#shared, 0, 0)
      Atomics.notify(this.#shared, 0)

      return
    }

    this.#wake()
  }

  readUnmute() {
    if (this.#readers === 0) throw new $$rookError('rwMutex has no read lock to release')
    this.#readers--
    if (this.#shared) {
      Atomics.sub(this.#shared, 0, 1)
      Atomics.notify(this.#shared, 0)

      return
    }

    this.#wake()
  }

  #available(write) {
    return !this.#writer && (!write || this.#readers === 0)
  }

  #acquire(write) {
    if (write) this.#writer = true
    else this.#readers++
  }

  #lock(write) {
    if (this.#shared && this.#tryShared(write)) return
    if (this.#shared || this.#waiting.length || !this.#available(write)) {
      throw new $$rookError('rwMutex is busy; await acquisition in an async method')
    }

    this.#acquire(write)
  }

  #wait(write) {
    if (this.#shared) return this.#waitShared(write)
    if (!this.#waiting.length && this.#available(write)) {
      this.#acquire(write)

      return
    }

    return new Promise((resolve) => this.#waiting.push({ write, resolve }))
  }

  #tryShared(write, state = Atomics.load(this.#shared, 0)) {
    if (state < 0 || (write && state !== 0)) return false
    if (Atomics.compareExchange(this.#shared, 0, state, write ? -1 : state + 1) !== state)
      return false
    this.#acquire(write)

    return true
  }

  async #waitShared(write) {
    for (;;) {
      const state = Atomics.load(this.#shared, 0)

      if (this.#tryShared(write, state)) return
      if (state >= 0 && (!write || state === 0)) continue
      if (typeof Atomics.waitAsync === 'function')
        await Atomics.waitAsync(this.#shared, 0, state).value
      else await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  #wake() {
    while (this.#waiting.length) {
      const request = this.#waiting[0]

      if (!this.#available(request.write)) return
      this.#waiting.shift()
      this.#acquire(request.write)
      request.resolve()
    }
  }
}

class $$mutexView {
  #owner
  #write

  constructor(owner, write) {
    this.#owner = owner
    this.#write = write
  }

  $$owner() {
    return this.#owner
  }

  mute() {
    if (this.#write) this.#owner.mute()
    else this.#owner.readMute()
  }

  muteAsync() {
    return this.#write ? this.#owner.muteAsync() : this.#owner.readMuteAsync()
  }

  unmute() {
    if (this.#write) this.#owner.unmute()
    else this.#owner.readUnmute()
  }
}

export function $$mutexOwner(value) {
  return value instanceof $$mutexView ? value.$$owner() : value instanceof $$rwMutex ? value : null
}

export function $$isMutexShape(shape) {
  return shape === 'mutex' || shape === 'readMutex' || shape === 'writeMutex'
}

export function $$mutexFromShape(shape) {
  const mutex = new $$rwMutex()

  if (shape === 'readMutex') return mutex.read
  if (shape === 'writeMutex') return mutex.write

  return mutex
}
