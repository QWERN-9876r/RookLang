import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { markupProject } from './project.ts'

const cli = new URL('../src/cli.ts', import.meta.url)
const cliTimeout = 15_000

function run(source: string, ...flags: string[]) {
  const dir = markupProject('rook-trace-')

  writeFileSync(join(dir, 'main.rk'), source)

  const result = spawnSync(process.execPath, [cli.pathname, 'run', ...flags, 'main.rk'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: cliTimeout,
  })

  if (result.error) throw result.error

  return result
}

// Let the child process enforce its own deadline before Vitest times out the test.
describe('goroutine diagnostics', { timeout: cliTimeout + 5_000 }, () => {
  it('reports a local deadlock at the channel operation', () => {
    const result = run('const jobs = chan<number>()\nconsole.log(<-jobs)\nclose(jobs)')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('deadlock')
    expect(result.stderr).toContain('main: receive jobs at main.rk:2')
  })

  it('reports all waits when real workers cannot proceed', () => {
    const result = run(
      `async func work(jobs <-chan number) {
    console.log(<-jobs)
}
const jobs = chan<number>()
const messages = chan<number>()
go work(jobs)
select {
case <-messages:
    close(jobs)
    close(messages)
}
`,
      '--trace',
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('main: select at main.rk:7')
    expect(result.stderr).toContain('work-1: receive jobs at main.rk:2')
  })

  it('lets a timer in a worker settle the wait and prints the exit summary', () => {
    const result = run(
      `async func work(jobs chan<- number) {
    <-after(425)
    jobs <- 4
}
const jobs = chan<number>()
const task = go work(jobs)
console.log(<-jobs)
await task
close(jobs)
`,
      '--trace',
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toBe('4\n')
    expect(result.stderr).toContain('trace: 0 live goroutines')
    expect(result.stderr).not.toContain('deadlock')
  })
  it('lists a goroutine still waiting when the program exits explicitly', () => {
    const result = run(
      `import { exit } from "node:process"
async func work(jobs <-chan number, ready chan<- number) {
    ready <- 0
    console.log(<-jobs)
}
const jobs = chan<number>()
const ready = chan<number>()
go work(jobs, ready)
<-ready
close(ready)
setTimeout(() => exit(0), 1000)
`,
      '--trace',
    )

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('trace: 1 live goroutine')
    expect(result.stderr).toContain('work-1: receive jobs at main.rk:4')
  })
})
