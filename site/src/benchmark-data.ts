import baseline from '../../bench/baseline.json' with { type: 'json' }

export const measurements = Object.values(baseline.results)
export const workerCount = baseline.workers
export const browserVersion = /HeadlessChrome\/(\d+)/.exec(baseline.browser)?.[1] ?? ''
