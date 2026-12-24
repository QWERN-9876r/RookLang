# Rook benchmarks

[Русский](README.ru.md)

Run `node bench/run.ts` on Node 24 with Chrome installed. Set `CHROME` if Chrome is in a
nonstandard location. The harness serves a loopback page with cross-origin isolation and
uses real Web Workers and the DOM. It compiles once outside the timed portion, runs each
workload twice to warm up, alternates Rook and handwritten JS, checks that they return the
same result, and reports the median of the next nine runs.

The handwritten versions use the browser primitives needed for each workload. The channel
baseline is a one-slot mailbox with a ready send and receive. The select baseline chooses
between the two ready-checked mailboxes. The worker workloads reuse workers, and markup
dispatches real clicks and updates text nodes. The figures apply to these workloads and
this machine.

CI runs the same harness against the base and proposed compilers on one runner. It fails
when a workload takes over 2 ms longer, is over 20% slower, and is still over 20% slower
after normalizing against the handwritten JS result. The documentation site reads the
published example measurement from `baseline.json`.

## Goroutine scheduler

Run `node bench/run.ts --scheduler`. Add `--stress` to increase the spawn burst from 1,000
to 10,000 calls. The pool persists across workloads.
`cold` measures one call. `ramp` measures the first burst while the pool grows. It records
worker greetings relative to the burst start (`helloMs` through completion, `allReadyMs` for
the last greeting). `ready` counts greetings since startup and `used` counts distinct workers
sent tasks in the sample. After ramp-up the harness waits outside the timer for all started
workers to greet it. Cases other than `cold` and `ramp` report the median of five timed runs
after one warm-up. The harness checks the result of each
case, including a pipeline using a worker-owned channel.

The `sequential` and `sequentialPair` workloads await each one- or two-argument
call before submitting the next. `pipeline` passes a worker-owned channel to another
worker. In `mainChannel`, two workers exchange 256 values through a single-slot
channel owned by the main thread. `bufferedChannel` sends 4,096 numbers through 64 slots.
`flagChannel` starts the reader first and sends 2,049 booleans through seven slots.
Each case checks the sum or true count after close. `channelOps` counts send,
receive and close requests arriving at the main thread, excluding job launches.
The server sets COOP and COEP so eligible pairs can use shared memory. Without
isolation or `Atomics.waitAsync`, the same program uses ordinary channels.

`singleLong` and `singleFlags` start the reader first and exercise a single slot
with 4,096 numbers and 2,049 booleans. Run `node bench/run.ts --scheduler --waits`
separately to collect `parks`, the number of asynchronous `Atomics.waitAsync`
registrations in the worker pair for the median sample. Immediate returns do
not count. Leave the probe off for timings because it changes the handoff cost.

`doubleChannel` sends 4,096 numbers through two slots with the producer
launched first. `wideChannel` starts the reader first and sends 16,384 numbers
through 257 slots to cover wraparound at a non-power-of-two capacity.
Both use the same worker functions as `mainChannel` and `bufferedChannel`.

The scheduler also measures groups of four calls with different argument counts.
`grouped` checks the sum of all individual results. `detached` discards results and
includes arithmetic between launches. `ranged` launches one scalar call per index.
For both workloads without handles, the harness counts completions and checks for
errors at the worker boundary. Here `count` is the number of loop iterations and
`calls` is the number of logical launches. All three use 10,000 calls with `--stress`.

Time in milliseconds (`ms`), calls, task messages (`posts`) and the peak number of workers
with outstanding calls (`peak`) refer to the selected run. The fraction of time with outstanding
calls per logical processor (`occupancy`) includes transport and waits. CPU usage is not measured.
Worker starts (`starts`) and port pairs (`links`) count all runs of that case including warm-up.

## Chrome profiler

Run `node bench/profiler.ts` with Chrome installed. The fixture allocates 65,536 shared
`uint32` elements and performs 2,048 writes per sample. It reports the median of ten samples
after a warmup, with separate times for snapshot creation and the write loop. The comparison
covers idle development, metadata capture, exact values and long-mode value previews.

### Worker rebalancing

The cold sample reports time to the first worker greeting (`helloMs`) and from the greeting
to completion (`replyMs`). The latter can overlap work already queued during startup.
`branchesCPU`, `dynamicCPU` and `sumsCPU` each run twelve jobs of two million iterations
with an if/else chain, a private runtime-sized Float64Array and three accumulators respectively.
The harness compares each aggregate with a sequential reference.

Each of three additional cases checks twelve independent results. `loopsCPU` uses a
125,000 × 16 loop nest, `arrayCPU` updates four private counters across two million
iterations, and `stagesCPU` computes the loop bound across two timer waits and transforms
the final sum. The four-worker mutex case includes staggered startup in `total`.

The scheduler suite includes twelve nested numeric calls (`nestedCPU`) and twelve reductions
after a timer (`resumedCPU`). An assist counts a dispatched job, including one taken back by
its origin. Run `node bench/rebalance.js` on Node 24 to isolate placement with a shared mutex.
Each of twelve calls spends 12 ms busy **after** releasing the lock. Compare `used` (threads),
`max` (largest number of calls per thread), `ms` (time after release) and `total` (including
startup). The skew case artificially delays other workers by 120 ms. This runtime benchmark
bypasses compiler hints for mutex admission.

### Paired worker measurements

Set `ROOK_BENCH_ROOT` to a checkout of the reference compiler, then run
`node bench/worker-cost.ts` and `node bench/worker-cost.ts --cold` separately.
Both compile the current scheduler fixture with each compiler and alternate the order
in one Chrome process. Each run opens a fresh document with HTTP caching disabled.
Before timing, the harness waits for at least 70% aggregate idle CPU over 500 ms.
The JSON includes this sample for each run. It cannot guarantee an idle host during execution.

The default mode runs 15 pairs of the scheduler suite. `dependentCPU` reads the preceding
accumulator on each iteration, so folding a repeating series cannot accelerate it.
Cold mode measures 31 pairs. `init` is the interval inside the worker module from its first
statement through installation of its message handler. `hello` includes startup, loading,
parsing and message delivery. `ms` ends at the first completed call. The raw and gzip byte
counts exclude the timing probe.

## Checked integer arithmetic

Run `node bench/integers.ts` with Node 24. For a paired run set `ROOK_BENCH_ROOT` to
a checkout of the reference compiler that supports checked integer arithmetic.
The harness compiles the same `integers.rk` with both compilers, loads a fresh module per
case to isolate JIT feedback, warms up five times and alternates execution order for
21 timed samples. Each sample checks a known result. The output lists static calls
to `$$checkInteger` in each function and median milliseconds per million iterations,
reference first. Static counts describe generated JS before any V8 optimizations.

The fixed loops cover ascending and descending counters, a cast from a numeric range,
a polynomial and bounded sums. `remainder` requires validation of a dynamic input.
`dynamic` repeats 50,000 iterations twenty times. In `guarded` an early return
narrows the loop bound. `descending` counts down and `dynamicRange` casts a numeric
range index to `int32`. The branches in `branched` alternately add and subtract the
index. In `piecewise` the condition constrains the operand of a multiplication.

When the compiler emits two loop versions, the static check count includes the checked
fallback. A safe bound selects the version without checks inside the loop. The
`identical` field compares the generated function texts. Timing differences on identical
functions indicate measurement or JIT variation.
