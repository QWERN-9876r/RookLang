import { func, method } from './types/constructors.ts'
import { OPAQUE, STRING, type ObjectType } from './types/model.ts'

const record: ObjectType = {
  kind: 'object',
  name: null,
  call: null,
  members: new Map(),
  index: OPAQUE,
}

export const STRUCT_OBJECT: ObjectType = {
  kind: 'object',
  name: 'Struct',
  call: null,
  members: new Map([
    ['toObject', method(func([OPAQUE], [record]))],
    ['toString', method(func([OPAQUE], [STRING]))],
  ]),
}
