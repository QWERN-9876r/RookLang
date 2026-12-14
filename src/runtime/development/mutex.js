import { $$inspectMutexIdentity, $$mutexRequest, $$mutexTransition } from './inspection-mutex.js'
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
  #id = $$inspectMutexIdentity()
  #holders = []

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

  $$attach(state, id) {
    this.$$checkShareable()
    this.#shared = state
    if (id) this.#id = 'mutex:' + id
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
    this.#release('write')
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
    this.#release('read')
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

  #release(mode) {
    const index = this.#holders.findIndex((entry) => entry.mode === mode)

    if (index >= 0) $$mutexTransition(this.#id, 'release', this.#holders.splice(index, 1)[0])
  }

  #acquire(write, request = $$mutexRequest(write)) {
    this.#holders.push(request)
    $$mutexTransition(this.#id, 'acquire', request)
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

    const request = $$mutexRequest(write)

    $$mutexTransition(this.#id, 'wait', request)

    return new Promise((resolve) => this.#waiting.push({ write, resolve, request }))
  }

  #tryShared(write, state = Atomics.load(this.#shared, 0), request) {
    if (state < 0 || (write && state !== 0)) return false
    if (Atomics.compareExchange(this.#shared, 0, state, write ? -1 : state + 1) !== state)
      return false
    this.#acquire(write, request)

    return true
  }

  async #waitShared(write) {
    let request

    for (;;) {
      const state = Atomics.load(this.#shared, 0)

      if (this.#tryShared(write, state, request)) return
      if (!request) {
        request = $$mutexRequest(write)
        $$mutexTransition(this.#id, 'wait', request)
      }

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
      this.#acquire(request.write, request.request)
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
