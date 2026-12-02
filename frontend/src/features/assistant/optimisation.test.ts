import { expect, it } from 'vitest'
import { technicalReference, reviseBuild, searchRefinement } from './conversation-memory'

it('uses the most recent exact hardware reference for a motherboard follow-up', () => {
  expect(technicalReference('What motherboard should I use?', ['I compared RTX 5080', 'Tell me about Ryzen 5 7600']))
    .toMatchObject({ name: 'Ryzen 5 7600', ambiguous: false })
})

it('requests clarification for multiple models and ignores prior topics for an explicit model', () => {
  const history = ['Compare Ryzen 5 7600 with Ryzen 5 9600X']
  expect(technicalReference('Which socket does it use?', history).ambiguous).toBe(true)
  expect(technicalReference('Which socket does the Ryzen 5 5600 use?', history)).toEqual({})
})

it('retains requirements during an explicit partial revision', () => {
  const confirmed = { max_budget: 3800, currency: 'MYR', in_stock: true, retained_ids: [4], min_vram_gb: 8 }
  expect(reviseBuild('Change RAM to 32 GB', confirmed)).toEqual({ ...confirmed, min_ram_gb: 32 })
  expect(searchRefinement('Below MYR 3.5k', { in_stock: true })).toEqual({ in_stock: true, max_price: 3500 })
})
