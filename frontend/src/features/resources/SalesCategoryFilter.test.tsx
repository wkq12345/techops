import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../../services/api-client'
import { SalesOrderCreateForm } from './SalesOrderCreateForm'

const cpu = { id: 1, sku: 'CPU-1', name: 'CPU', category_id: 11, status: 'active', tracking_type: 'quantity', selling_price: '100.00' }
const notebook = { id: 2, sku: 'NB-1', name: 'Notebook', category_id: 20, status: 'active', tracking_type: 'serial', selling_price: '500.00' }

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup() {
  const get = vi.spyOn(apiClient, 'get').mockImplementation(async (url, options) => {
    const term = (options?.params as Record<string, string> | undefined)?.search ?? ''
    const data = String(url).endsWith('/products') ? [cpu, notebook].filter(product => (product.name + product.sku).toLowerCase().includes(term.toLowerCase()))
        : String(url).endsWith('/warehouses') ? [{ id: 1, name: 'Main', code: 'WH-1', status: 'active' }]
        : String(url).endsWith('/inventory-locations') ? [{ id: 7, warehouse_id: 1, name: 'Rack A', code: 'BIN-7', status: 'active', available_quantity: 10 }]
          : String(url).endsWith('/inventory-units') ? [{ id: 5, product_id: 2, warehouse_id: 1, bin_id: 7, serial_number: 'SN-1', status: 'available' }] : []
    return { data: { data } } as never
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><SalesOrderCreateForm onCancel={() => {}} onCreated={() => {}} /></QueryClientProvider>)
  return get
}

describe('sales order product lookup', () => {
  const lookup = () => screen.getByRole('searchbox', { name: 'Search or scan SKU / barcode' })

  it('adds an exact scanned SKU, then submits the per-item location', async () => {
    const get = setup()
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: {} } as never)
    expect(screen.queryByLabelText('Category')).toBeNull()
    fireEvent.change(lookup(), { target: { value: 'CPU-1' } })
    fireEvent.keyDown(lookup(), { key: 'Enter' })
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/v1/products', expect.objectContaining({
      params: expect.objectContaining({ search: 'CPU-1', status: 'active' }),
    })))
    await screen.findByText('CPU-1', { selector: '.sales-order-item .sku-cell' })
    expect(lookup()).toHaveValue('')
    expect(post).not.toHaveBeenCalled()
    await screen.findByRole('option', { name: /WH-1.*Main/ })
    expect(screen.getByLabelText(/^Warehouse/)).toHaveValue('')
    fireEvent.change(screen.getByLabelText(/^Warehouse/), { target: { value: '1' } })
    await screen.findByRole('option', { name: /BIN-7.*Rack A/ })
    fireEvent.change(screen.getByLabelText(/^Inventory location/), { target: { value: '7' } })
    expect(document.querySelector('.sales-order-total strong:last-child')).toHaveTextContent('RM 100.00')
    fireEvent.click(screen.getByRole('button', { name: 'Create order' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/sales-orders', {
      customer_id: null, tax_rate: 0, notes: null,
      items: [{ product_id: 1, warehouse_id: 1, bin_id: 7, quantity: 1, inventory_unit_id: null }],
    }))
  })

  it('keeps the warehouse and serial fields on each selected product line', async () => {
    setup()
    fireEvent.change(lookup(), { target: { value: 'Notebook' } })
    fireEvent.click(await screen.findByRole('button', { name: /Notebook.*NB-1/ }))
    fireEvent.change(lookup(), { target: { value: 'CPU' } })
    fireEvent.click(await screen.findByRole('button', { name: /CPU.*CPU-1/ }))
    const [serialLine, cpuLine] = Array.from(document.querySelectorAll<HTMLElement>('.sales-order-item'))
    expect(within(serialLine).getByLabelText(/^Serial/)).toBeInTheDocument()
    expect(within(cpuLine).queryByLabelText(/^Serial/)).toBeNull()
    fireEvent.click(within(serialLine).getByRole('button', { name: 'Remove item' }))
    expect(document.querySelectorAll('.sales-order-item')).toHaveLength(1)
    expect(document.querySelector('.sales-order-total strong:last-child')).toHaveTextContent('RM 100.00')
  })

  it('loads subsequent product pages from Browse', async () => {
    const get = setup()
    get.mockImplementation(async (url, options) => {
      if (String(url).endsWith('/products')) return { data: (options?.params as Record<string, string> | undefined)?.cursor
        ? { data: [{ ...cpu, id: 3, sku: 'CPU-2' }], next_cursor: null }
        : { data: [cpu], next_cursor: 'next-page' } } as never
      return { data: { data: [] } } as never
    })
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Load more products' }))
    await screen.findByRole('button', { name: /CPU-2/ })
    expect(get).toHaveBeenCalledWith('/api/v1/products', expect.objectContaining({ params: expect.objectContaining({ cursor: 'next-page' }) }))
    expect(screen.getByRole('button', { name: /CPU-1/ })).toBeInTheDocument()
  })
})
