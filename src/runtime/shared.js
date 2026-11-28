// State of a module, `state items []Item = []` at its top level: the set of the updates of the
// components that read it, which every change of it runs.

import { $$onRemove } from './markup.js';

// A component adds its update while it is on the page: `{if}`, `{switch}` or `{for}` that removes
// it takes the update away.
export function $$watch(listeners, update) {
  listeners.add(update);
  $$onRemove(() => listeners.delete(update));
}

// After a change of the state: the updates run on a copy, since one may remove a component, or
// add one, that listens too.
export function $$changed(listeners) {
  for (const update of [...listeners]) {
    if (listeners.has(update)) update();
  }
}

// Public store fields use the same notification sets as state of a module.
export const $$storeListeners = Symbol.for('rook.storeListeners');

// Each read site remembers the last instance in its markup block. The same callback is counted
// once per store, even if multiple expressions or blocks read it.
export function $$observeStore(update) {
  const root = new Map();
  const blocks = new WeakMap();
  const counts = new Map();

  const drop = (listeners) => {
    const count = counts.get(listeners) - 1;

    if (count > 0) counts.set(listeners, count);
    else {
      counts.delete(listeners);
      listeners.delete(update);
    }
  };

  $$onRemove(() => {
    for (const listeners of root.values()) drop(listeners);
    root.clear();
  });

  return (site, value, owner) => {
    let sites = root;

    if (owner) {
      if (owner.removed) return value;
      sites = blocks.get(owner);

      if (!sites) {
        sites = new Map();
        blocks.set(owner, sites);
        owner.cleanups.push(() => {
          for (const listeners of sites.values()) drop(listeners);
          sites.clear();
        });
      }
    }

    const next = value?.[$$storeListeners];
    const previous = sites.get(site);

    if (previous === next) return value;
    if (previous) drop(previous);
    if (next) {
      next.add(update);
      counts.set(next, (counts.get(next) ?? 0) + 1);
      sites.set(site, next);
    } else sites.delete(site);

    return value;
  };
}
