# Rook DevTools Profiler Specification

[Русский](devtools-profiler.ru.md)

[UI specification](devtools-profiler-ui.md) defines the updated visualization and interaction requirements.

**Status** — 0.1. Core requirements agreed. Recording parameters will be established with the prototype.

The Rook panel in Chrome DevTools records an application and reconstructs its observable
state at a selected event. Shared memory, goroutines, channel queues and mutexes can be
inspected at the same point in the recording.

## 1. Scope

- Supported entry points are the Vite dev server, an explicit development build and a
  dedicated standalone Rook development mode. Recording is a user action in development.
  A flag, opening the panel or reloading from the extension cannot instrument production.
- Memory in the panel means **only Rook-managed shared memory**. This includes shared
  structures, shared typed arrays, pools and observable bookkeeping regions. Ordinary JS
  heap, Chrome process memory and external buffers fall outside this measurement.
  A channel's inspector can display its queued values without counting them in the memory map.
- The first version observes the main Chrome page and its Rook browser workers. Embedded
  frames and external workers require a separate decision. Seeking controls the recording
  view. The application continues executing independently of the cursor.

### Extension source

The extension is written in Rook. Its .rk source covers DevTools panel registration, the
interface and both visualizations, Chrome API access, recording storage and replay, filters
and export. The interface uses Rook components. Manifest V3, HTML entry points, styles and
type declarations can use the formats required by Chrome and the build tools.

The build compiles .rk into JavaScript and produces a separate directory Chrome can open
through **Load unpacked**. Its executable panel code comes from Rook and its dependencies.
There is no parallel handwritten JS or TS implementation of the extension logic. The
current JS prototype is replaced during implementation. The extension is built separately
from the application it inspects.

## 2. Recording and timeline

1. **Record** starts with a consistent snapshot of existing entities. **Record reload**
   captures application startup. When an initial snapshot is unavailable, the panel shows
   the available range and offers recording from reload.
2. While recording, the timeline follows the latest event. The user can pin the cursor
   in the past while capture continues. **Latest event** resumes following the live end.
3. After capture stops, users can seek with the mouse or keyboard, step to adjacent events
   or select an event from the log. The timeline displays elapsed time from the recording
   start. An event number disambiguates equal timestamps.
4. Memory, goroutines, channels, mutexes and open details share one cursor. Selection stays
   attached to the entity ID. Seeking outside an entity's lifetime indicates whether the
   entity is still to be allocated or has already been released.

## 3. Shared memory views

| View                             | Requirement                                                                                                                                                                                                                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory usage bar                 | Shows occupied and free bytes against known total capacity, with colored portions for structures, arrays and bookkeeping. The legend highlights the selected category on the map and in the list.                                                                                            |
| Rectangular memory map (treemap) | Packs occupied blocks from the top left. Each rounded rectangle scales the map width and height by the square root of the block’s share of total capacity. The frame grows for additional rows and clips the zoomed map without scrollbars. The summary shows total capacity and free space. |
| Tree and details                 | Pools expand into named structures and arrays. Structures expand into fields and nested values. Arrays expand into indexed elements and ranges. Small rectangles remain accessible through the tree.                                                                                         |

Entity details show the ID, type when available, payload bytes, allocated block bytes, pool
and offset, array length and element type, observed threads and lifetime events. Field and
element values are available with value capture enabled. Large arrays expand in ranges.

A backing buffer is counted once across workers and array views. Nested data is shown inside
its existing block. Unknown sizes are labeled and excluded from known totals.

The log distinguishes allocation, release to the pool, relocation on growth, backing buffer
growth and content updates. Releasing a block makes its space reusable and can leave pool
capacity unchanged. If the runtime cannot observe the exact release of a standalone buffer,
the panel indicates the uncertainty. A garbage collection notification timestamps observation
of the event and gives no exact time of memory release.

**Acceptance example.** An 8 KiB pool contains 3 KiB and 1 KiB blocks. A separate array
occupies 2 KiB. Without bookkeeping, the summary shows 10 KiB capacity and 6 KiB occupied.
The rectangle areas have the ratio 3 : 1 : 2. Releasing the 1 KiB block leaves 10 KiB capacity,
raises free space from 4 KiB to 5 KiB, and leaves rectangles in the ratio 3 : 2. Seeking back
restores the original map and expandable structure.

## 4. Goroutines, channels and mutexes

- **Goroutines.** Details show the ID, function, source location when available, thread,
  observed parent and time spent in the selected state. States include waiting for a worker,
  running, waiting on a timer, send, receive, select, mutex or other await, returned, failed
  and cancelled. Unobservable wait reasons are labeled unknown. Running measures the interval
  between observed runtime transitions separately from CPU time.
- **Channels.** Show the ID or name, owner thread, capacity, open or closed state, buffered
  messages in queue order and waiting senders and receivers. Unbuffered channels list pending
  sends separately. Select alternatives share a wait ID. A message leaves the queue upon
  receive, and the receiving goroutine represents subsequent work. An application event is
  required to mark completion of the application-specific operation.
- **Mutexes.** An rwMutex shows its ID, associated structure or field when available, read or
  write mode, holders, waiters and wait duration. A mutex is active if it has a holder or
  waiter. The panel shows observable ordering without a FIFO guarantee. An unknown holder
  identity is labeled explicitly.

## 5. Event log, historical values and limits

The primary format is a versioned array of events. Each entry contains an event type,
sequence number, time, thread and entity IDs and event data. State immediately after
event N is reconstructed from an initial or intermediate snapshot and the events through N.
Repeated playback of one recording yields the same state.

Main-thread and worker timestamps share a time base. Replay preserves observable causal
ordering on each entity, including allocation before release and send before receive.
Batch arrival is a secondary ordering input. Capture describes observable runtime state.
A gap affecting reconstruction marks the interval incomplete until the next consistent snapshot.

**Value capture is a separate opt-in.** Historical values come from the recording's events
and snapshots. Expanding history involves no live object read or invocation of user code, and
the profiler keeps no object alive for display. Default JSON export contains metadata only.
Including captured values requires a separate export choice. Recording and export stay local.

In exact recordings, a structure update can carry a value at `data.valuePath`. Replay
replaces that field or subtree. Large repeated strings are stored once. The
`[id, string]` entries in `data.strings` define `{ "$$rookString": id }` references in that
event and later events. Metadata-only export omits the references and the string dictionary.

| Mode                               | Policy                                                                                                                                                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Exact short recording**          | Preserves exact supported updates and values. Reaching the limit stops capture at the last trustworthy position.                                                                                      |
| **Long recording with truncation** | Allows bounded value previews and a shorter available history. The panel identifies omissions, truncation and the replay range. Dropping early history requires a retained snapshot at the new start. |

Limit sizes, snapshot frequency and acceptable development overhead will come from prototype
measurements. The first benchmark uses synthetic data, including a large shared array with
frequent updates. Measure metadata-only overhead separately from both value-capture modes.

## 6. Production is a required boundary

**The profiler adds exactly 0 lines and 0 bytes to production builds.** This applies to
page output, workers, the inline runtime and the standard runtime import path. These
artifacts contain no profiler imports, extension bridge, message handlers, dev flag checks,
counters, timers, event buffers or global inspector registration. Where source maps are
produced, they contain no profiler code or metadata.

- Compile-time or module resolution selects the development variant. Use a separate route
  or generate instrumentation as a build step. Verify the guarantee with minification and
  tree shaking disabled as well.
- The current prototype ships the bridge in the standard runtime and can record production
  apps. Move that path into development. The existing Vite option that forces Rook tracks
  into production also falls under this requirement.
- The proposed control is clean commit 21429e9, before the browser timeline and extension
  prototypes. Apply unrelated changes to both builds and keep inputs, dependencies, flags
  and paths fixed.
- Compare deterministic artifacts byte for byte, including page output, worker chunks,
  separate runtime modules and inline output. Check the module graph and confirm in Chrome
  that the production app exposes no bridge.
- On a production page the panel indicates that a development build is required. It does
  not inject instrumentation into the built application.

## 7. Acceptance

| Check                            | Expected outcome                                                                                                                                                                 | Evidence                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| AC-01. Production                | Production artifacts match the control byte for byte. An explicit flag or opening the extension cannot start recording.                                                          | Artifact and module graph comparison, plus a Chrome integration test.                                 |
| AC-02. Development entry points  | Recording works in Vite dev, explicit development builds and standalone development. Recording from reload includes startup.                                                     | Run all three entry points in Chrome.                                                                 |
| AC-03. Timeline                  | Pinning a past event freezes every view at that point while the app continues. Repeated seeks to the same point produce the same snapshot.                                       | Panel integration and replay tests.                                                                   |
| AC-04. Memory                    | The 10 KiB example has the specified total and proportions. Array views do not double count. Release updates both the map and expanded details.                                  | Model test and a browser test of block sizes and keyboard expansion.                                  |
| AC-05. Goroutines and channels   | A buffered message, a blocked send, a timer wait and select alternatives appear before their transition and update after it.                                                     | Deterministic Rook scenario with multiple workers.                                                    |
| AC-06. Mutexes                   | Two read holders and a waiting writer appear together. Releasing the readers shows the writer's successful acquisition.                                                          | Test with real browser workers and controlled synchronization.                                        |
| AC-07. Values                    | Recorded values for structures, arrays and channel messages match their historical positions. The log lacks values without opt-in. Default JSON excludes them even after opt-in. | Replay both ways and inspect both export choices.                                                     |
| AC-08. Limits and gaps           | Exact mode stops at the last trustworthy point. Long mode shows omissions and replay boundaries. A snapshot restores reliability after a gap.                                    | Force a limit and drop a batch in a transport test.                                                   |
| AC-09. Extension written in Rook | A clean build produces an executable package from .rk source. The built panel loads in Chrome, attaches to a dev application and replays its recording.                          | Check build inputs, load the package into a clean Chrome profile and complete the recording workflow. |

## 8. Prototype decisions

- Numeric limits for each mode, memory budget and snapshot frequency.
- Effect of development profiling on throughput, UI latency and worker synchronization.
- The Rook operations whose shared memory updates and causal ordering can be fully observed.
  External writes to buffers need an explicit incomplete-data indicator.
- The standalone development interface and compatibility with older JSON recordings.

The implementation order is to prove production isolation, build the extension from Rook,
define the protocol and
snapshot reconstruction, build both memory views, connect goroutine, channel and mutex
state, then validate both recording modes against the same workload in Chrome.
