import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiClient } from '../../services/api-client'
import { HardwareCompatibility } from './HardwareCompatibility'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shows unknown compatibility and sends stock and budget constraints for replacements', async () => {
  const selected = { catalogue_id: 1, product_id: null, name: 'Reference CPU', quantity: 1, offer: null }
  const result = {
    status: 'unknown', verified: false, items: [selected],
    pricing: { mapped_subtotal: '0.00', unpriced_lines: 1, complete: false },
    results: [{ rule: 'cpu_socket', status: 'unknown', message: 'CPU socket needs verification.', evidence: [] }],
  }
  vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: [{ ...selected, category: 'cpu', generic: false }] } })
  const post = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({ data: { data: result } })
    .mockResolvedValueOnce({ data: { data: [] } })
  render(<QueryClientProvider client={new QueryClient()}><HardwareCompatibility stockAllowed /></QueryClientProvider>)
  await screen.findByRole('option', { name: /Reference CPU/ })
  fireEvent.change(screen.getByRole('combobox', { name: /Component 1/ }), { target: { value: 'catalogue:1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Validate configuration' }))
  expect(await screen.findByText('CPU socket needs verification.')).toBeVisible()
  expect(screen.getByText(/1 unpriced lines/)).toBeVisible()
  fireEvent.change(screen.getByRole('combobox', { name: 'Component to replace' }), { target: { value: '1' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: /Maximum mapped build budget/ }), { target: { value: '400' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Replacement in stock' }))
  fireEvent.click(screen.getByRole('button', { name: 'Find replacements' }))
  expect(await screen.findByText('No replacement meets the selected constraints.')).toBeVisible()
  expect(post).toHaveBeenLastCalledWith('/api/v1/hardware-compatibility/alternatives', expect.objectContaining({
    items: [{ catalogue_id: 1, category: 'cpu', quantity: 1 }], replace_index: 0, in_stock: true, max_budget: 400,
  }))
})

