# Concurrency in rooklang 1.1.0

**English** · [Русский](concurrency-1.1.ru.md)

Rebuild the main program and all worker bundles with the same compiler and runtime.
Deploy them together and invalidate cached worker URLs. No new syntax or compiler switch is required.
The worker count, thresholds and generated code below describe this implementation. Programs
should synchronize through channels, locks and awaited results.

**Timing change since 1.0.1.** A ready local `select` commits immediately and enters its branch
after one await. The same applies to an immediate `default`. An extra Promise handoff used to
give other microtasks time to run. A JavaScript callback queued by another microtask can now
observe the branch already executed. If the branch needs that callback's result, await it explicitly.

## From a go expression to a worker

Web Workers in browsers and worker threads in Node start on demand. The pool normally targets
one worker per logical processor (`navigator.hardwareConcurrency`, fallback 4). Modules share the
budget. A worker must know the requested module. An idle worker of another module can give up its
place unless it owns channels. Pinned owners and progress requirements can take the pool above
its usual target. A goroutine waiting in `await` frees its thread for another call.

```go
func calc(x number, y number) number { return x * y }

async func run(a number, b number, c number) number {
  const first = go calc(a, b)
  const second = go calc(b, c)
  const d = b * c
  const third = go calc(d, a)
  return (await first) + (await second) + (await third)
}
```

In this example the generated plan groups the first two calls when the primitive checks pass
and tracing is off. The third launches separately after computing `d`. All three launches
precede the first await.

- The compiler records eligible functions as numbered entries. A launch plan tells the pool how
  many calls to distribute, which entries to use and where to take their arguments. Different
  functions can share a plan. Several small calls can share a message. Each result and exception
  belongs to its own call. One failure does not discard independent calls.
- Local reads and safe numeric arithmetic can bridge launches. Checks protect against JavaScript
  objects whose `valueOf` runs user code. When evaluation may have effects, staged plans keep
  launch sites in source order or the compiler uses individual calls. If evaluating a later
  argument throws, earlier calls have already launched.
- Direct `await go` with suitable scalar arguments avoids bookkeeping for a separately cancellable
  handle. A lone numeric call in a browser can be queued while the first worker module loads.
  Sequential awaits still serialize calls. Save the Promises before awaiting to overlap work.
- A range launching independent small calls can send spans of indices. For large ranges the
  runtime limits the number of items per message to 512. Detached launches do not imply a join.
  Ordinary arguments and results are copied. Transferring an ordinary typed array's buffer
  detaches it at the sender. Shared structures retain their shared storage and mutexes.

## Balancing blocked and nested calls

The scheduler reserves work for starting workers and tracks unfinished calls separately from
current execution. Estimated computation after a wait contributes one unit per 65,536 iterations,
rounded up and clamped to 1–64 units, or 4 when unknown. Completed timings help break ties.
After two suspended calls, the third launch can start a fourth worker if capacity permits.
A suspended worker can still receive a call needed to unblock its peers.

For example, twelve calls may each acquire the same structure mutex, update a counter, release
the lock and compute for 12 ms. For a recognized initial lock the scheduler can wait up to 8 ms
for contention to ease before dispatch. The worker must acquire the mutex itself. Work after
unlocking can spread across workers. Keeping the lock during computation serializes all twelve
critical sections regardless of pool size.

Nested `go` normally runs in its parent's worker. For independent numeric work, the owner keeps
local work and offers excess jobs to a coordinator. The origin takes jobs from one end of its
queue and idle workers of the same module take from the other. The owner evaluates supported
waits, scalar setup and intermediate expressions in order. Only inputs of an independent
computation can move after a wait or matching unlock. The Promise, live stack, channel ports,
cleanup and held locks stay in place. Failed jobs are never replayed.

Cancellation can remove queued work. Cancelling a running top-level call can terminate its
worker and reject other calls waiting there. Cancelling a started nested call rejects its
Promise while its code may continue. Cancellation does not undo writes or messages.

### Which calculations can move?

- The runtime checks for finite numeric inputs, safe loop bounds and at least 65,536 estimated
  iterations. Nested ranges starting at zero contribute to the weight. The compiler checks
  both arms of conditionals and preserves the order of dependent accumulator updates.
- Private numeric array literals and private `make(float32[], width)` or `float64` buffers
  require proven in-bounds indices, such as a bounded counter or a proven wrapping cursor.
  Dynamic buffers have a combined limit of 4,194,304 elements. Each invocation retains its own
  buffers and accumulators across chunks. Shared arrays and unproven accesses stay on the ordinary path.
- The worker checks elapsed time every `floor(262144 / weight)` outer iterations, with weight
  bounded to 1–65,536. It can yield after 6 ms. This is a cooperative check, with no deadline
  or interruption in the middle of an iteration.
- For updates such as `sum += i % 17`, the compiler can prove the integer increments repeat
  independently of the sums. Within a chunk the worker measures a complete period and scales
  its delta, then runs the remainder and final expression normally. Limits include period
  ≤ 4,096 and end ≤ 2³¹, with bounds on initial values and absolute increments to ensure exact
  JavaScript arithmetic. Fractional, array-dependent or sum-dependent updates skip this shortcut.

## go for

The loop waits for all successful parts. It creates at most four parts per processor, or one
per processor for object or array captures, limited by the number of elements. Each part uses
absolute indices and writes only its own elements. Ordinary arrays are copied. Private typed
slices travel by transfer and only modified slices need to come back. An explicitly shared
`make(float64[], n, shared)` allows direct writes. Completion messages can cover several parts.
Nested parallel loops can execute parts locally. A rejected part can reject the loop while other
parts finish. There is no rollback.

Specialized dispatch checks primitive captures and intact fixed-size built-in typed arrays.
Custom or resizable arrays take the general path. A loop containing detached `go` calls has
different completion rules from `go for`.

## Channels and select

A private `const ch = chan<number>(1)` can become a local slot when the compiler proves each
send has space and its paired receive has a value. Supported types include numbers, booleans,
strings and bigints. Examples include sending a literal or an unchanged numeric loop index,
then receiving immediately. A two-way receive select can use the proof when exactly one of
two distinct private channels is ready. The slot must be empty on the loop back edge. A final
close is allowed. Aliasing, capturing or passing the channel elsewhere prevents this replacement.
Ready local operations retain their await boundaries.

A select evaluates operands once in source order. Null channels disable their cases. Multiple
ready cases are chosen randomly, with no source-order priority. Default applies only when none
is ready. Blocking and cross-thread cases use the general protocol to commit a single winner.

Ordinary channels have one queue owner. The main thread already has a worker connection.
For calls and replies carrying channel handles, the pool can open a direct MessageChannel
to a worker owner on demand. Passing channels through channels can require connecting potential
relays when the first channel travels. Pure computations need no peer ports.

### A private producer and consumer

```go
async func sendNumbers(pipe chan number, n number) {
  for i in 0..n { pipe <-i }
  close(pipe)
}

async func consume(pipe chan number) number {
  let total = 0
  for value in pipe { total += value }
  return total
}

async func pipeline(n number) number {
  const pipe = chan<number>(64)
  const producer = go sendNumbers(pipe, n)
  const consumer = go consume(pipe)
  await producer
  return await consumer
}
```

The compiler recognizes this narrow five-statement parent with a private number or boolean
channel of literal capacity 1–65,536, two named launches with the channel first and numeric
extra arguments, and two joins. It checks the producer loop and final close and the consumer's
draining reduction. Escaping handles, select or cancellation invalidate this proof.

With SharedArrayBuffer and Atomics.waitAsync available, the pair can share Float64 or Uint8
slots and atomic control words. Browser deployments need cross-origin isolation. Without
support, or with tracing or profiling enabled, the ordinary owner handles the channel.

One slot uses a specialized occupancy and waiter protocol. Larger buffers have separate read
and write cursors. Each side caches a lower bound on available values or space, refreshing it
when exhausted. Every element is published individually. The wait loop adapts its short spin
to the peer's progress, then parks with Atomics.waitAsync. Wakeups target waiting peers.
FIFO order and backpressure hold even at capacity one. Closing wakes waiters and the receiver
drains buffered values before observing the closed channel.

## Worker startup and measurements

For inline output, the runtime source generator records dependencies ahead of time. The compiler
includes reachable helpers, preserves initializers, classes and side effects, and keeps the full
channel interface when it escapes. Unused movable computations can be omitted. Tracing and
dispatch tables defer work until needed. Imported runtime modules follow a separate path.

The following medians compare the builds immediately before and after the final optimization
pass during 1.1.0 development. They do not measure the entire upgrade from 1.0.1 or compare
with handwritten JavaScript. Chrome 159 reported 14 logical processors. Paired runs alternated
order in fresh documents with cache disabled. Before each run a 500 ms sample had to show at
least 70% idle CPU. This cannot exclude contention during a run.

| Metric                                          | Before |  After |
| ----------------------------------------------- | -----: | -----: |
| Inline worker, bytes                            | 95,322 | 74,489 |
| gzip, bytes                                     | 25,332 | 18,290 |
| JS initialization excluding fetch and parse, ms |  0.275 |  0.260 |
| Full cold start, ms                             |  4.475 |  4.410 |
| nestedCPU, ms                                   |  1.735 |  0.150 |
| resumedCPU, ms                                  |  4.250 |  1.440 |
| loopsCPU, ms                                    |  1.915 |  0.125 |
| arrayCPU, ms                                    |  5.305 |  3.180 |
| stagesCPU, ms                                   |  5.615 |  2.830 |
| branchesCPU, ms                                 |  3.360 |  0.240 |
| dynamicCPU, ms                                  |  4.280 |  3.575 |
| sumsCPU, ms                                     |  3.100 |  0.130 |
| dependentCPU, ms                                |  4.030 |  3.980 |
| 10,000 ranged launches, ms                      |  0.325 |  0.195 |
| sequential, ms                                  |  1.300 |  1.420 |
| sequentialPair, ms                              |  1.340 |  1.415 |
| parallel, ms                                    |  1.030 |  1.035 |

Cold startup improved in only 17 of 31 pairs. The scheduler used 15 pairs. Sequential medians
rose and parallel time barely changed. The largest gains depend on eligible reductions. For
10,000 ranged launches the message count fell from 56 to 28.

From a source checkout run `node bench/run.ts --scheduler --stress`, `node bench/rebalance.js`
and, with `ROOK_BENCH_ROOT` pointing to the reference checkout, `node bench/worker-cost.ts`
and `node bench/worker-cost.ts --cold`. Compare identical inputs, browser, worker limits and
cache settings. Separate first launch, warmed execution and time after releasing a lock.
