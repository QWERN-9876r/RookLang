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

## Chrome profiler

Run `node bench/profiler.ts` with Chrome installed. The fixture allocates 65,536 shared
`uint32` elements and performs 2,048 writes per sample. It reports the median of ten samples
after a warmup, with separate times for snapshot creation and the write loop. The comparison
covers idle development, metadata capture, exact values and long-mode value previews.
