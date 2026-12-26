import type { Plugin } from 'vite'
import { buildProgram } from './programs.ts'

const PROGRAM = `comp Counter() {
    state count = 0
    return <main>
        <button onClick={count++}>{count}</button>
        <p>{count * 2}</p>
        <small>{§}</small>
    </main>
}
document.body.append(<Counter />)
`

function traced(source: string) {
  return buildProgram(source, { markup: true, trace: true })
}

export function livePrograms(): Plugin {
  const id = 'virtual:live-programs'

  return {
    name: 'rook-live-programs',
    resolveId: (source) => (source === id ? '\0' + id : null),
    load(loaded) {
      if (loaded !== '\0' + id) return null

      const pulse = traced(PROGRAM.replace('§', '"§"'))
      const task = (capacity: number) =>
        traced(`const jobs = chan<number>(${capacity})
jobs <- 7
console.log(<-jobs)
`)
      const empty = task(0)
      const buffered = task(1)

      return `${pulse.imports}
${empty.imports}
export const PULSE = ${pulse.value};
export const SOURCE = ${JSON.stringify(PROGRAM)};
export const TASKS = [${empty.value}, ${buffered.value}];`
    },
  }
}
