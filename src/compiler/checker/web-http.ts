import { PROMISE, promiseOf } from './promise.ts'
import {
  BOOL,
  createClass,
  func,
  method,
  nullable,
  NUMBER,
  OPAQUE,
  property,
  STRING,
} from './types.ts'

// The playground has no lib.dom.d.ts. Keep the common request and response boundaries typed.
const headers = createClass('Headers')
const request = createClass('Request')
const response = createClass('Response')

headers.ctor = func([OPAQUE], [], { required: 0 })
headers.members.set('get', method(func([STRING], [nullable(STRING)]), headers))
headers.members.set('has', method(func([STRING], [BOOL]), headers))
headers.members.set('set', method(func([STRING, STRING], []), headers))
headers.members.set('append', method(func([STRING, STRING], []), headers))
headers.members.set('delete', method(func([STRING], []), headers))

request.ctor = func([STRING, OPAQUE], [], { required: 1 })
request.members.set('url', property(STRING, request))
request.members.set('method', property(STRING, request))

response.ctor = func([OPAQUE, OPAQUE], [], { required: 0 })
response.members.set('status', property(NUMBER, response))
response.members.set('ok', property(BOOL, response))
response.statics.set(
  'redirect',
  method(func([STRING, NUMBER], [response.instance], { required: 1 }), response),
)
response.statics.set(
  'json',
  method(func([OPAQUE, OPAQUE], [response.instance], { required: 1 }), response),
)

for (const each of [request, response]) {
  each.members.set('headers', property(headers.instance, each))
  each.members.set('text', method(func([], [promiseOf(PROMISE, [STRING])]), each))
  each.members.set('json', method(func([], [promiseOf(PROMISE, [OPAQUE])]), each))
}

export const HTTP_CLASSES = [request, response, headers]
