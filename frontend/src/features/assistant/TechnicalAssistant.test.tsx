import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AssistantAnswer } from './AssistantAnswer'

afterEach(cleanup)

const source = { id: 1, title: 'AMD specifications', publisher: 'AMD', url: 'https://amd.com/',
  version: '1', heading: 'Processor socket', page: 3, content: 'Use socket AM5.',
  related_hardware: [{ id: 2, name: 'Ryzen 5 9600X', manufacturer: 'AMD' }] }

it('renders a generated answer and its citation', () => {
  render(<AssistantAnswer repair={false} answer={{ status: 'answered', sources: [], claims: [{ text: 'The CPU uses socket AM5.', citation: source }] }} />)
  expect(screen.getByText('The CPU uses socket AM5.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'AMD specifications' })).toHaveAttribute('href', 'https://amd.com/')
  expect(screen.getByText(/Processor socket .*p. 3/)).toBeVisible()
  expect(screen.getByText(/Related hardware .*Ryzen 5 9600X/)).toBeVisible()
})

it('labels repair retrieval as guidance and shows the source', () => {
  render(<AssistantAnswer repair answer={{ status: 'retrieval_only', sources: [source], claims: [] }} />)
  expect(screen.getByText(/Reference guidance/)).toBeVisible()
  expect(screen.getByText(/Answer generation is unavailable/)).toBeVisible()
  expect(screen.getByRole('link', { name: 'AMD specifications' })).toBeVisible()
})

it('shows insufficient evidence without inventing a source', () => {
  render(<AssistantAnswer repair={false} answer={{ status: 'insufficient_evidence', sources: [], claims: [] }} />)
  expect(screen.getByText(/insufficient evidence/)).toBeVisible()
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
})
