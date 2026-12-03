const $$anonKey = Symbol.for('rook.struct.anonymous')

function $$anonymous() {
  return (globalThis[$$anonKey] ??= new WeakMap())
}

export function $$saveAnonymous(value, capture, original = false) {
  $$anonymous().set(value, { capture, original })
}

export function $$anonymousCapture(value) {
  return $$anonymous().get(value)?.capture
}

export function $$originalAnonymous(value) {
  return $$anonymous().get(value)?.original === true
}
