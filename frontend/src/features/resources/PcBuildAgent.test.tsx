import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiClient } from '../../services/api-client'
import { PcBuildAgent } from './PcBuildAgent'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('requires review and clears confirmation after a constraint changes', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: [] } })
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: {
    status: 'candidate', message: 'Review compatibility.', steps: [], alternatives: [],
    quotation: { status: 'unknown', verified: false, items: [], total: '4900.00', technical_evidence: [], findings: [] },
  } } })
  render(<QueryClientProvider client={new QueryClient()}><PcBuildAgent intake={{
    status: 'review', questions: [], steps: [], requirements: { max_budget: 5200, currency: 'MYR', usage: 'gaming', in_stock: true },
  }} /></QueryClientProvider>)
  const review = screen.getByRole('checkbox', { name: 'I reviewed these requirements' })
  const generate = screen.getByRole('button', { name: 'Generate build preview' })
  expect(screen.getByDisplayValue('gaming')).toBeVisible()
  expect(generate).toBeDisabled()
  fireEvent.click(review)
  expect(generate).toBeEnabled()
  fireEvent.change(screen.getByRole('spinbutton', { name: /Maximum budget/ }), { target: { value: '5000' } })
  expect(generate).toBeDisabled()
  fireEvent.click(review)
  fireEvent.click(generate)
  expect(await screen.findByText('Purchase subtotal RM 4900.00')).toBeVisible()
  expect(screen.getByText('Remaining budget RM 100.00')).toBeVisible()
  expect(screen.getByText('Compatibility verification is incomplete.')).toBeVisible()
  expect(post).toHaveBeenLastCalledWith('/api/v1/pc-build-agent/plan', expect.objectContaining({
    requirements: expect.objectContaining({ max_budget: 5000, in_stock: true }), confirmed: true,
  }), expect.anything())
})
