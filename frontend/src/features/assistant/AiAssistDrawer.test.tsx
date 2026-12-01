import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiClient } from '../../services/api-client'
import { AiAssistButton } from './AiAssistButton'
import { AiAssistProvider, useAiAssist } from './AiAssistProvider'

const auth = vi.hoisted(() => ({ id: 1, permissions: ['products.view'], roles: ['admin'] }))
vi.mock('../auth/use-current-user', () => ({ useCurrentUser: () => ({ data: auth }) }))

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false })
  Object.defineProperty(HTMLDialogElement.prototype, 'show', {
    configurable: true, value: function (this: HTMLDialogElement) { this.open = true },
  })

  auth.id = 1
  auth.roles = ['admin']
  auth.permissions = ['products.view']
  vi.stubEnv('VITE_HARDWARE_SEARCH', 'true')
  vi.stubEnv('VITE_TECHNICAL_ASSISTANT', 'true')
  vi.stubEnv('VITE_PC_BUILD_AGENT', 'true')
  vi.stubEnv('VITE_HARDWARE_COMPATIBILITY', 'true')
  vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: [] } })
})
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

function Links() {
  const assist = useAiAssist()
  return <><AiAssistButton /><Link to="/modules/repairs">Repair tickets page</Link>
    <button onClick={() => assist?.show('repair', { label: 'REP-123', record: { type: 'repair', id: 8 } })}>Open repair context</button></>
}

function Workspace() {
  return <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/modules/products']}>
    <AiAssistProvider><Links /></AiAssistProvider>
  </MemoryRouter></QueryClientProvider>
}

function send(text: string) {
  const composer = screen.getByRole('textbox', { name: 'Message AI Assist' })
  fireEvent.change(composer, { target: { value: text } })
  fireEvent.keyDown(composer, { key: 'Enter' })
}

it('retains results through close, resize and navigation, and updates the default category', async () => {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: [] } })
  render(<Workspace />)
  fireEvent.click(screen.getByRole('button', { name: 'AI Assist' }))
  expect(screen.getByRole('combobox', { name: 'Assistant category' })).toHaveValue('search')
  const handle = screen.getByRole('separator', { name: 'Resize AI Assist' })
  fireEvent.keyDown(handle, { key: 'ArrowLeft' })
  expect(handle).toHaveAttribute('aria-valuenow', '440')
  send('Find a GPU with at least 8GB VRAM')
  expect(await screen.findByText('No hardware matches these filters.')).toBeVisible()
  expect(post).toHaveBeenCalledWith('/api/v1/hardware-search', expect.objectContaining({ filters: { category: 'gpu', specs: [{ field: 'vram_gb', minimum: 8 }] } }), expect.anything())
  fireEvent.click(screen.getByRole('button', { name: 'Close assistant' }))
  fireEvent.click(screen.getByRole('link', { name: 'Repair tickets page' }))
  fireEvent.click(screen.getByRole('button', { name: 'AI Assist' }))
  expect(screen.getByRole('combobox', { name: 'Assistant category' })).toHaveValue('repair')
  expect(screen.getByText('No hardware matches these filters.')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Clear chat' }))
  fireEvent.click(screen.getByRole('button', { name: 'Keep conversation' }))
  expect(screen.getByText('No hardware matches these filters.')).toBeVisible()
})

it('sends only a repair reference on explicit submission and resets history when the user changes', async () => {
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: { status: 'insufficient_evidence', claims: [], sources: [] } } })
  const view = render(<Workspace />)
  fireEvent.click(screen.getByRole('button', { name: 'Open repair context' }))
  expect(screen.getByText('Context · REP-123')).toBeVisible()
  expect(post).not.toHaveBeenCalled()
  send('Which socket should I check?')
  expect(await screen.findByText(/insufficient evidence/)).toBeVisible()
  expect(post).toHaveBeenCalledWith('/api/v1/technical-assistant', {
    question: 'Which socket should I check?', context: { type: 'repair', id: 8 },
  }, expect.anything())
  auth.id = 2
  view.rerender(<Workspace />)
  fireEvent.click(screen.getByRole('button', { name: 'AI Assist' }))
  expect(within(screen.getByRole('log')).queryByText('Which socket should I check?')).toBeNull()
})

it('hides the global entry when the account lacks product access', () => {
  auth.roles = []
  auth.permissions = ['sales.create']
  render(<Workspace />)
  expect(screen.queryByRole('button', { name: 'AI Assist' })).toBeNull()
})

it('cancels a pending browser request and retries the same turn', async () => {
  const post = vi.spyOn(apiClient, 'post').mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ data: { data: [] } })
  render(<Workspace />)
  fireEvent.click(screen.getByRole('button', { name: 'AI Assist' }))
  send('Find an AM5 processor')
  const signal = post.mock.calls[0][2]?.signal
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
  expect(signal?.aborted).toBe(true)
  expect(screen.getByText(/Request cancelled/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Retry request' }))
  expect(await screen.findByText('No hardware matches these filters.')).toBeVisible()
  expect(screen.getAllByText('Find an AM5 processor')).toHaveLength(1)
})

it('compares keyword, semantic and hybrid through three explicit search requests', async () => {
  vi.stubEnv('VITE_HARDWARE_SEARCH_COMPARE', 'true')
  const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { data: [] } })
  render(<Workspace />)
  fireEvent.click(screen.getByRole('button', { name: 'AI Assist' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Search mode' }), { target: { value: 'compare' } })
  send('Find an AM5 processor')
  expect(await screen.findByRole('heading', { name: 'semantic' })).toBeVisible()
  expect(post.mock.calls.map(([, payload]) => payload)).toEqual(
    ['keyword', 'semantic', 'hybrid'].map(mode => expect.objectContaining({ mode, limit: 5 })),
  )
})
