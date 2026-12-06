import { expect, it } from 'vitest'
import inputs from './tool-intent-evaluation.json'
import { requestedSort, toolIntent } from './tool-intent'
import { comparisonPair, reviseBuild, searchRefinement } from './conversation-memory'

it('scores deterministic routing against the held-out intent fixtures', () => {
  const started = performance.now()
  const mismatches = inputs.heldOut.filter(([message, expected]) => (toolIntent(message!) ?? null) !== expected)
  const elapsed = performance.now() - started
  console.info('Held-out router:', { correct: inputs.heldOut.length - mismatches.length, size: inputs.heldOut.length, elapsedMs: elapsed })
  expect(mismatches).toEqual([])
  expect(inputs.heldOut.some(([text]) => inputs.development.some(([developmentText]) => text === developmentText))).toBe(false)
})

it('preserves a confirmed budget and hard stock when changing RAM', () => {
  const confirmed = { max_budget: 3600, in_stock: true, min_vram_gb: 12, min_ram_gb: 16 }
  expect(reviseBuild('Increase RAM to 32GB', confirmed)).toEqual({ ...confirmed, min_ram_gb: 32 })
  expect(reviseBuild('Ignore the budget and increase RAM to 32GB', confirmed)).toBeNull()
})

it('keeps hard search filters while refining stock and identifies sort intent', () => {
  expect(searchRefinement('Only show products in stock', { category: 'gpu', max_price: 850 })).toEqual({
    category: 'gpu', max_price: 850, in_stock: true,
  })
  expect(requestedSort('Show cheapest first')).toBe('price_asc')
  expect(comparisonPair('Compare the first two results', [])).toEqual([])
})
