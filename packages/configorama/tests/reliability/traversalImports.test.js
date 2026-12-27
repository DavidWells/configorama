const { test } = require('uvu')
const assert = require('node:assert/strict')
const { runChild } = require('./runner')
const mapData = require('../../src/utils/mapData')
const { createBudget } = require('../../src/utils/resolutionBudget')
const { currentContext, withContext } = require('../../src/utils/encoders/opaque')

test('tree size does not multiply module loads in traversal', async () => {
  // Observe the loader in a private process. Timing depends on Node version and import order.
  const child = await runChild(['-e', `
    require('./src')
    const mapData = require('./src/utils/mapData')
    const validate = require('./src/utils/validateStructure')
    const { scan } = require('./src/utils/expressions/scan')
    const Module = require('node:module')
    const load = Module.prototype.require
    let loads = 0
    Module.prototype.require = function (id) {
      loads++
      return load.call(this, id)
    }
    const values = Array(100).fill('plain')
    validate(values)
    mapData(values, value => { scan(value); return value })
    process.stdout.write(String(loads))
  `])
  assert.equal(child.code, 0, child.stderr)
  assert.equal(child.stdout, '0')
})

test('each mapped node charges the current resolution even across async boundaries', async () => {
  const walk = maxVisitedNodes => {
    return withContext(async () => {
      currentContext().budget = createBudget({ resolutionLimits: { maxVisitedNodes } })
      await Promise.resolve()
      return mapData(['a', 'b'], value => value)
    })
  }
  await Promise.all([
    assert.rejects(walk(2), { code: 'resolution_limit' }),
    walk(3).then(result => assert.deepEqual(result, ['a', 'b'])),
  ])
})

test.run()
