const RETRY_DELAYS = [250, 750]

function wait(delay, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, delay)

    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }

    signal.addEventListener('abort', finish, { once: true })
  })
}

export async function retryLoad(load, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await load()
    } catch (error) {
      signal.throwIfAborted()

      const delay = RETRY_DELAYS[attempt]

      if (delay === undefined) throw error
      await wait(delay, signal)
    }
  }
}
