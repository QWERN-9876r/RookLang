import * as core from 'virtual:rook-runtime-development/index.js'
import * as flatbuffers from 'virtual:rook-runtime-development/flatbuffers.js'

// The same module can be loaded by the sandbox's async function and by a Blob worker.
Reflect.set(globalThis, Symbol.for('rook.sandbox.runtime'), { ...core, ...flatbuffers })
