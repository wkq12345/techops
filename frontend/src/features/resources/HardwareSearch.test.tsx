import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiClient } from '../../services/api-client'
import { HardwareResults, searchFilters, searchHardware, type HardwareMatch } from './HardwareSearch'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('forwards deterministic budget, category and capacity constraints to hybrid search', async () => {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: [] } })
  const query = 'Find an in-stock 1TB NVMe SSD under RM300'
  const filters = searchFilters(query, { status: 'active' })
  const { signal } = new AbortController()
  await searchHardware(query, filters, 'hybrid', signal)
  expect(post).toHaveBeenCalledWith('/api/v1/hardware-search', {
    query, mode: 'hybrid', limit: 8,
    filters: { category: 'storage', status: 'active', in_stock: true, max_price: 300, specs: [{ field: 'capacity_gb', minimum: 1000 }] },
  }, { signal })
})

it('keeps catalogue references separate from selected business products', () => {
  const source: HardwareMatch = { hardware_catalogue_id: 1, linked_product_id: null, name: 'Reference part', category: 'cpu',
    manufacturer: 'AMD', specifications: { power_w: null }, in_stock: null, is_active_offer: null, selling_price: null,
    sku: null, generic_gpu_family: false }
  render(<HardwareResults rows={[source, { ...source, hardware_catalogue_id: 2, name: 'Office CPU', linked_product_id: 3,
    in_stock: true, is_active_offer: true, selling_price: '499.00' }]} onSelect={vi.fn()} />)
  expect(screen.getByText(/Catalogue only/)).toBeVisible()
  expect(screen.getByText(/In stock/)).toBeVisible()
  expect(screen.getAllByRole('button', { name: 'Select product' })).toHaveLength(1)
})
