// Optional worker instrumentation. Send counts on the existing reply so
// probes do not create additional messages between the two endpoints.
{
  const { waitAsync } = Atomics
  const post = globalThis.postMessage.bind(globalThis)
  let parks = 0

  Atomics.waitAsync = (...args) => {
    const wait = waitAsync(...args)

    if (wait.async) parks++

    return wait
  }

  globalThis.postMessage = (data, ...args) => {
    if (data?.returned !== undefined) {
      data.parks = parks
      parks = 0
    }

    post(data, ...args)
  }
}
