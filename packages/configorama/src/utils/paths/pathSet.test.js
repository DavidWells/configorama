/* Tests for PathSet (getProperties' resolved-path set) */
const { test } = require('uvu')
const assert = require('uvu/assert')
const { PathSet } = require('./pathSet')

// Membership must match the JSON.stringify(path) string set it replaced
function stringSet(paths) {
  const set = new Set(paths.map((p) => JSON.stringify(p)))
  return (p) => set.has(JSON.stringify(p))
}

test('has() matches exact paths only, not prefixes or extensions', () => {
  const set = new PathSet()
  set.add(['a', 'b'])
  assert.ok(set.has(['a', 'b']))
  assert.not.ok(set.has(['a']))
  assert.not.ok(set.has(['a', 'b', 'c']))
  assert.not.ok(set.has([]))
})

test('array indices and numeric-string keys are different segments', () => {
  const set = new PathSet()
  set.add(['list', 0])
  assert.ok(set.has(['list', 0]))
  assert.not.ok(set.has(['list', '0']))
  set.add(['map', '1'])
  assert.ok(set.has(['map', '1']))
  assert.not.ok(set.has(['map', 1]))
})

test('the empty path and odd keys behave like their JSON keys', () => {
  const added = [[], ['__proto__'], ['a.b'], ['a', 'b'], ['', 0], ['\ud800'], ['x', 'constructor']]
  const probes = [...added, ['a'], ['a.b', 'c'], [''], ['', '0'], ['\udc00'], ['x'], ['constructor']]
  const set = new PathSet()
  for (const p of added) set.add(p)
  const expected = stringSet(added)
  for (const p of probes) assert.is(set.has(p), expected(p), JSON.stringify(p))
})

test('child() walks the same nodes as has()', () => {
  const set = new PathSet()
  set.add(['a', 0, 'b'])
  const a = PathSet.child(set.root, 'a')
  const a0 = PathSet.child(a, 0)
  assert.ok(PathSet.child(a0, 'b').member)
  assert.is(PathSet.child(a, '0'), undefined)
  assert.is(PathSet.child(undefined, 'a'), undefined)
})

test.run()
