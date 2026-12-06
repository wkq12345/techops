import { expect, it } from 'vitest'
import { citedHardware, comparisonPair, contextualQuestion, reviseBuild, searchRefinement } from './conversation-memory'
import type { Requirements } from '../resources/PcBuildAgent'
import type { HardwareMatch, SearchFilters } from '../resources/HardwareSearch'
import evaluation from './conversation-evaluation.json'

const confirmed: Requirements = {
  max_budget: 5000, currency: 'MYR', usage: 'gaming', in_stock: true,
  min_ram_gb: 16, min_storage_gb: 1000, min_vram_gb: 8, retained_ids: [22], required_ids: [17],
  manufacturers: [{ category: 'cpu', name: 'AMD', required: true }],
}
const filters: SearchFilters = { category: 'gpu', max_price: 1200, in_stock: true, specs: [{ field: 'vram_gb', minimum: 8 }] }

for (const [split, cases] of Object.entries(evaluation)) {
  it('evaluates deterministic follow-ups in ' + split, () => {
    let correct = 0
    let preservation = 0
    let applicable = 0
    const timing: number[] = []
    for (const item of cases) {
      const [kind, text, changes] = item as [string, string, object | null]
      const baseline = kind === 'search' ? filters : confirmed
      const start = performance.now()
      const actual = kind === 'search' ? searchRefinement(text, filters) ?? null : reviseBuild(text, confirmed)
      timing.push(performance.now() - start)
      const expected = changes ? { ...baseline, ...changes } : null
      if (expected && 'in_stock' in expected && expected.in_stock === null) expected.in_stock = undefined
      try { expect(actual).toEqual(expected); correct++ } catch { /* Report the full split before failing. */ }
      if (changes && kind !== 'search') {
        for (const [key, value] of Object.entries(confirmed)) {
          if (key in changes) continue
          applicable++
          try { expect((actual as Requirements | null)?.[key as keyof Requirements]).toEqual(value); preservation++ } catch { /* Count all fields. */ }
        }
      }
    }
    timing.sort((a, b) => a - b)
    console.info(JSON.stringify({ split, correct, cases: cases.length, preservation, applicable,
      p50_ms: timing[Math.floor(timing.length / 2)], p95_ms: timing[Math.ceil(timing.length * .95) - 1] }))
    expect(correct / cases.length).toBeGreaterThanOrEqual(.9)
    expect(preservation).toBe(applicable)
  })
}

it('bounds question context and ignores old or unrelated history', () => {
  const question = contextualQuestion('What about its socket?', [
    'Ryzen 7 7700', ...Array.from({ length: 70 }, () => 'Further question'), 'Ryzen 5 9600X', 'What about the RTX 5080?',
  ])
  expect(question).toContain('RTX 5080')
  expect(question).toContain('Ryzen 5 9600X')
  expect(question).not.toContain('Ryzen 7 7700')
  expect(contextualQuestion('What about its socket?' + 'x'.repeat(700), ['Ryzen 5 9600X']).length).toBe(600)
})

it('compares the first two distinct stable catalogue IDs', () => {
  const rows = [{ hardware_catalogue_id: 3 }, { hardware_catalogue_id: 3 }, { hardware_catalogue_id: 5 }] as HardwareMatch[]
  expect(comparisonPair('Compare the first two products.', rows)?.map(row => row.hardware_catalogue_id)).toEqual([3, 5])
})

it('uses a stable cited hardware ID and avoids guessing an ambiguous subject', () => {
  const source = { id: 99, title: 'AMD specification', url: 'https://example.test/spec', publisher: 'AMD',
    version: '1', heading: 'Processor', page: null, related_hardware: [{ id: 12, name: 'Ryzen 5 9600X', manufacturer: 'AMD' }] }
  const answer = { status: 'retrieval_only' as const, sources: [source], claims: [] }
  expect(citedHardware('What about its power?', answer)).toBe(12)
  expect(citedHardware('What about the RTX 5080?', answer)).toBeUndefined()
  source.related_hardware.push({ id: 13, name: 'Ryzen 7 9700X', manufacturer: 'AMD' })
  expect(citedHardware('What about its power?', answer)).toBeUndefined()
})
