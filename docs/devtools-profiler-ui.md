# Rook DevTools Profiler UI Specification

[Русский](devtools-profiler-ui.ru.md) · [Technical specification](devtools-profiler.md)

Status — agreed concept for implementation. This document refines the interface requirements,
including replacing the donut chart with a memory usage bar. The technical specification
defines recording and replay, observable data, and the production boundary.

## 1. Primary workflow

The user picks a moment in the recording, sees the application state at that moment, and
opens a specific value. In comparison mode, they select two points, find changes, and
navigate from the inspector to the associated event. The reference workflow is to find a
`SharedRecord` instance in Catalog relay and follow changes to `revision` and `values`.

Application state means the Rook data available to the profiler. The memory summary covers
Rook-managed shared memory. Seeking changes the recording view while the application
continues executing.

## 2. Layout

```text
Recording stopped · Value previews                 [New recording ▾]
◀ ▶   +2.242 s #583  [Compare]                              [Latest]
      ─────●──────[24]────░░░░──────◆──────────────────────────────
                           gap
Memory   Goroutines   Channels   Mutexes   Events
┌──────────────────────────────────────┬─────────────────────────────┐
│ 32.3 of 64.3 MiB used · 50%          │ SharedRecord #ea1b3a36      │
│ ████████████░░░░░░░░░░░░             │ 2 MiB · At cursor           │
│ [Map | List]          [Search…]      │ [All fields | Changed]      │
│ ┌────────────────────────────────┐   │ revision    63 → 64  [pin]  │
│ │ [SharedRecord] [SharedRecord]  │   │ ▸ values    number[]        │
│ │ 2 MiB · rev 64  2 MiB · rev 18 │   │ description "Catalog"       │
│ └────────────────────────────────┘   │ ▸ Allocation details        │
└──────────────────────────────────────┴─────────────────────────────┘
```

- The recording header and timeline stay at the top. The overview and inspector scroll independently.
- In the wide layout, the inspector sits on the right. A divider adjusts its width with a
  pointer or keyboard within limits that keep both panes readable.
- In the narrow layout, selection opens the inspector in a dedicated view within the panel.
  The timeline stays available. Back or Escape restores the tab, query, scroll, zoom, and
  selection. Focus returns to the originating control when it is still available.
- Resizing the panel or switching views preserves the selected event and entity. Set the
  layout breakpoint according to the space both panes need to remain readable.

## 3. Recording and status

The panel distinguishes waiting for the runtime, ready, starting, recording, stopped, and
stopped at a limit. Before recording, it shows the available actions. When the development
runtime is absent, it explains how to prepare the application for recording.

**New recording** lets users choose what to capture and whether to start from the current
page or reload. During reload, the header indicates that the panel is waiting for the
application. The action is labeled as a new recording because it replaces the current one.
The header of an active or completed recording shows the capture mode used for it.

| Capture mode   | Result                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Metadata only  | The default. Records states, types, and sizes. Long capture is enabled by default and can discard old events while recording continues. |
| Value previews | Enables value capture in long mode. Large values are retained within preview limits, and early events may be dropped.                   |
| Exact values   | Enables value capture in exact short mode. Reaching a limit stops at the last trustworthy position.                                     |

Users can stop the capture and navigate retained events during recording. Capture settings
apply to the next recording. JSON export is available in the recording menu. Including
captured values in the export remains a separate explicit choice.

## 4. Timeline and comparison

- When recording starts, the cursor follows the latest event. Moving the cursor, stepping
  back, or selecting a log entry switches to history. **Latest** resumes following.
  Previous and next step through retained events in recording order.
- In **Memory**, the default **Memory steps** scale gives equal space to each playable state.
  Between memory steps, users can seek to events by sequence. **Recorded time** spaces
  events by elapsed time from the recording start. Shifting scales preserves the selected
  event. Event numbers order entries with equal timestamps. The cursor displays its time and event number. Seeking feedback shares the event caption row so it does not shift the graph or workspace.
- Dragging the cursor selects the nearest available event. The selected moment applies to
  every tab, the event log, and the inspector. Zoom keeps the current position in view.
- Overlapping markers for the selected entity form a group with an event count. Clicking
  the group zooms to its interval. Clicking a single marker selects its event. Markers
  and groups have labels available on hover and keyboard focus.
- Hatch gaps with known bounds. Mark state after a gap as incomplete until the next
  consistent snapshot. When only the gap's existence is known, describe the available
  data without assigning it a fabricated position. Mark truncated history separately
  and indicate the first available point.
- Compare fields that are known reliably at both points. If either endpoint falls outside
  the retained range, report it and let the user clear the comparison. Mark unknown
  values and incomplete state explicitly.

Use **Play memory changes** to replay the retained memory states in order. The map animates
allocations, releases, repositioning, resizing and edits. Playback uses the full timeline
and the recorded duration at 1×. When several updates fall within one display frame, the map
shows their resulting state. Each retained event remains selectable with the timeline or step
controls. Seeking, stepping or zooming pauses playback. The browser motion preference applies
to transitions.

Allocation, structure and array creation, and release are marked on the Memory timeline even
with no object selected. Long recordings prioritize these events when older traffic is
compacted. The retained gaps and the initial snapshot remain visible.

The memory graph shares the timeline's cursor, zoom and axis mode. It shows occupied
bytes and known capacity as separate lines and breaks the lines at incomplete intervals.
Click or drag on the graph to seek. Mark the recorded peak and increases or decreases
above the selected threshold. Nearby markers group and can be clicked to zoom. Controls
jump directly to the peak or the next jump.

**Compare** uses the current event as **After** and asks for **Before**. Choose it on
the timeline or graph, or use the recording start or preceding memory change. At the
first event, Compare selects the retained range. The highlighted range has independently
adjustable endpoints, while the cursor can move through the recording. The summary gives
occupied and capacity deltas, counts retained allocation and release events in the interval,
and opens lists of added, released, and resized allocations.
Selecting an entry opens its inspector at the relevant endpoint. On the After map, a
plus marks newly allocated blocks.

## 5. Shared memory

### Summary

The usage bar shows occupied bytes as a share of known total capacity. Colored portions
of the used area represent structures, arrays, and bookkeeping. Free capacity appears
on the bar and in the text summary, for example `32.3 MiB used of 64.3 MiB · 50% · 32 MiB free`.
Calculate the percentage before rounding the displayed amounts. Show a dedicated state
for zero or unknown capacity in place of a percentage.

The legend shows categories and their sizes. Selecting a category highlights it in the
map and list, and selecting it again clears the highlight. Zero-byte categories take up
no space in the interactive legend. Format sizes in B, KiB, MiB, and GiB. Exact byte counts
are available in tooltips or technical details.

### Map

- The visible frame defines the base width `W` and height `H` of the memory area. For a
  block of `bytes` bytes and known total `capacity`, the base dimensions are
  `width = W × √(bytes / capacity)` and `height = H × √(bytes / capacity)`. Zoom scales
  both dimensions proportionally. Limit corner rounding to fit each block.
- Pack larger blocks first. For each block, find the leftmost position at which its full
  height fits, checking the edges of blocks already placed. Use the topmost position
  when several positions are equally far left. Keep the order stable for the same input.
  The frame can grow vertically at base scale and clips magnified content without scrollbars.
  New blocks move toward the left by at most 90 px in at most 280 ms. Free space remains background.
- Color identifies category, an outline marks selection, and an icon or label marks a
  change from Before. Bookkeeping blocks follow the same sizing formula. Small blocks that
  are difficult to select on the map remain accessible through the legend and list.
- Reveal details as space allows, starting with the type or entity name, followed by
  size and a short preview such as `revision 64`. A tooltip on hover or focus shows
  the full name, short ID, size, and available preview. Escape dismisses it.
- Clicking or activating a block from the keyboard opens its inspector. Provide
  **Zoom in**, **Zoom out**, and reset beside the map. Drag the magnified map or focus it and use the arrow keys to pan. Seeking preserves zoom and the viewport position.
  The inspector remains attached to the selected ID.

### List

**Map** shows the map and **List** shows the list. Both share the name, type, and ID search,
category highlight, and selected entity. The list supports sorting by size and expanding
pools. Show recorded capacity for a pool and known allocation size for a structure or
array. Display each instance ID once. Label unknown sizes explicitly and exclude them
from known totals. Provide distinct short messages for an empty map, an empty list,
and a search with no results.

## 6. Inspector

- The header shows a name, short ID, and a measurable size or state. Below it, provide
  previous and next entity events and access to the entity's entries in the event log.
- The first view of a structure shows each field's name, type, and available value.
  Expand objects and arrays recursively like the browser console. Large arrays expand
  in indexed ranges, with rows built on demand. Distinguish array length from the
  number of retained elements. References to observable entities open their inspectors
  with a way back.
- Render `null`, an empty array, an empty string, and zero as values. Use separate labels
  for a truncated preview, an uncaptured value, and incomplete state. A metadata-only
  recording shows one notice above the tree and an explicit action to start a new
  recording with previews. Historical values come from the recording. The historical
  inspector does not read live application objects.
- In comparison mode, provide **All fields** and **Changed**. A changed scalar shows
  Before → After. An array shows its length change and the number of differences between retained
  elements that can be compared. Expanding a range reveals the specific indices and
  value pairs. Link to the event that caused a change when it is known and retained.
- Pin is an icon button with an accessible name, tooltip, and pressed state. It appears
  when a row is hovered or focused. Pinned fields stay visible and appear first.
  Expanded branches and pins persist while seeking within a recording. When an entity
  has yet to be allocated, has been released, or is unavailable at the cursor, keep it
  selected and show the applicable state.
- Technical metadata sits in a collapsible section. Channels lead with state, queue,
  and waiting participants. Mutexes lead with holders and waiters. Goroutines lead with
  state, thread, and time in state. Open related entities directly from the inspector.

## 7. Responsiveness and accessibility

- Primary actions work with a pointer and keyboard. Icon controls have accessible names.
  Selection and keyboard focus look distinct. Statuses remain meaningful without color.
  Timeline navigation does not intercept typing in search.
- Hover links the same entity across the map, list, and log where visible. Focus provides
  the same information. Hover leaves the selected moment and inspector unchanged.
- During rapid seeking, apply the last selected position. Value trees build only expanded
  rows. Long logs and lists render the visible range. When reconstruction takes time,
  show which snapshot is displayed and which moment is loading. Keep the snapshot labeled
  with its actual position until the new one arrives.
- Controls, tooltips, and labels remain readable in light and dark themes. Short
  transitions can accompany opening the inspector and changing selection. Honor
  `prefers-reduced-motion` by updating without movement animation.

## 8. Acceptance criteria

1. **Catalog relay.** Record with previews, select a `SharedRecord` on the map, seek to an update and choose **Compare**.
   Set **Before** to an earlier retained update for that entity. Verify that `revision` changed.
   Expand `values`, navigate to a changed retained index, and open the associated event
   if retained. Verify that Back returns to the same entity.
2. **Capture.** A default recording shows types and one metadata-only notice. A new
   recording with previews shows values including `0`, `null`, and `""`. A large array
   is marked as a truncated preview. Default export excludes values.
3. **Memory.** An 8 KiB pool contains 3 KiB and 1 KiB blocks, and a standalone array
   occupies 2 KiB. The summary shows 6 of 10 KiB. Each block scales both dimensions by
   the formula. Releasing the 1 KiB block changes the summary to 5 of 10 KiB. Seeking back
   restores the previous sizes. Free space remains background and the pool row shows 8 KiB.
4. **Timeline.** Zoom into grouped markers. Verify a gap up to the next consistent
   snapshot, a comparison endpoint falling out of range, equal event timestamps, and returning to the latest
   event. Every tab uses the same moment.
5. **Adaptive layout.** Verify wide and narrow layouts, resizing, opening and returning
   from the inspector, themes, and keyboard navigation. Search, selection, scroll,
   expanded branches, and zoom survive the specified transitions.
6. **Load.** In a long recording with thousands of events, seek quickly, zoom, filter the
   list, and expand a large array. The panel applies the last action, preserves navigation,
   and shows omitted intervals at their known bounds.
