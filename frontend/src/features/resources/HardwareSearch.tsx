import { Button } from '../../components/ui/Button'
import { apiClient } from '../../services/api-client'
import type { Context } from '../assistant/assistant-categories'

export const searchModes = ['keyword', 'semantic', 'hybrid'] as const
export type SearchMode = typeof searchModes[number]
type SpecFilter = { field: string; minimum: number }
export interface SearchFilters {
  category?: string; business_category_id?: number; status?: string; product_type?: string
  brand_id?: number; min_price?: number; manufacturer?: string; socket?: string; memory_type?: string; in_stock?: boolean; max_price?: number; specs?: SpecFilter[]
}
export interface HardwareMatch {
  hardware_catalogue_id: number
  name: string
  manufacturer: string
  category: string
  linked_product_id: number | null
  sku: string | null
  in_stock: boolean | null
  selling_price: string | null
  is_active_offer: boolean | null
  generic_gpu_family: boolean
  specifications: Record<string, unknown>
  score?: number
}

export const money = new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' })

export function searchFilters(query: string, context?: Context['filters']): SearchFilters {
  const filters: SearchFilters = Object.fromEntries(Object.entries(context ?? {}).filter(([, value]) => value != null))
  const budget = query.match(/\b(?:under|below|up to|at most|max(?:imum)?(?: budget)?)\s*(?:RM|MYR)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k\b)?(?!\d|[,.]\d)/i)
  if (budget) {
    const value = Number(budget[1].replaceAll(',', '') + (budget[2] ? '.' + budget[2] : '')) * (budget[3] ? 1000 : 1)
    if (value <= 1_000_000_000) filters.max_price = value
  }
  if (/\bin[- ]stock\b/i.test(query)) filters.in_stock = true
  const category = [
    [/\b(?:motherboard|mainboard)s?\b/i, 'motherboard'], [/\b(?:GPU|graphics card)s?\b/i, 'gpu'],
    [/\b(?:SSD|NVMe|hard drive)s?\b/i, 'storage'], [/\b(?:CPU|processor)s?\b/i, 'cpu'],
    [/\b(?:RAM|memory kit)s?\b/i, 'ram'], [/\b(?:PSU|power suppl(?:y|ies))s?\b/i, 'psu'],
    [/\b(?:case|chassis)s?\b/i, 'case'],
  ].find(([pattern]) => (pattern as RegExp).test(query))?.[1]
  if (!filters.category && typeof category === 'string') filters.category = category
  const manufacturer = query.match(/\b(?:AMD|Intel|NVIDIA)\b/i)?.[0]
  if (manufacturer && filters.category === 'cpu') filters.manufacturer = manufacturer
  const socket = query.match(/\b(?:AM[45]|LGA\s?\d{4})\b/i)?.[0]
  if (socket) filters.socket = socket.replaceAll(' ', '').toUpperCase()
  const memory = query.match(/\bDDR[345]\b/i)?.[0]
  if (memory) filters.memory_type = memory.toUpperCase()
  const vram = query.match(/\b(\d+(?:\.\d+)?)\s*GB\s+(?:of\s+)?VRAM\b/i)?.[1]
  const storage = filters.category === 'storage' ? query.match(/\b(\d+(?:\.\d+)?)\s*(TB|GB)\b/i) : null
  if (vram) filters.specs = [{ field: 'vram_gb', minimum: Number(vram) }]
  if (storage) filters.specs = [{ field: 'capacity_gb', minimum: Number(storage[1]) * (storage[2].toUpperCase() === 'TB' ? 1000 : 1) }]
  return filters
}

export async function searchHardware(query: string, filters: SearchFilters, mode: SearchMode, signal: AbortSignal, limit = 8) {
  return (await apiClient.post<{ data: HardwareMatch[] }>('/api/v1/hardware-search',
    { query, mode, filters, limit }, { signal })).data.data
}

function availability(row: HardwareMatch) {
  if (!row.linked_product_id) return 'Catalogue only'
  if (row.is_active_offer === false) return 'Inactive product'
  if (row.in_stock == null) return 'Availability unknown'
  return row.in_stock ? 'In stock' : 'Out of stock'
}

export function HardwareResults({ rows, onOpen, onSelect, selectLabel, busy, compare }: {
  rows: HardwareMatch[]
  onOpen?: (row: HardwareMatch) => void
  onSelect?: (row: HardwareMatch) => void
  selectLabel?: string
  busy?: boolean
  compare?: boolean
}) {
  if (!rows.length) return <p>No hardware matches these filters.</p>
  return <ul className="ai-assist-results">
    {rows.map(row => <li key={row.hardware_catalogue_id} className="ai-assist-card">
      <strong>{row.name}</strong>
      <p className="muted-text">{row.manufacturer} · {row.category.toUpperCase()} · {availability(row)}</p>
      {row.linked_product_id && <p>{row.selling_price == null ? 'Price unavailable' : money.format(Number(row.selling_price))}</p>}
      {compare && row.score != null && <p>Score {row.score.toFixed(4)}</p>}
      {row.generic_gpu_family && <p>GPU family reference. Check the exact board before using its dimensions.</p>}
      <details><summary>Specifications</summary><dl>
        {Object.entries(row.specifications ?? {}).filter(([, value]) => value === null || typeof value !== 'object').map(([key, value]) =>
          <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{value === null ? 'Unknown' : String(value)}</dd></div>,
        )}
      </dl></details>
      <div className="ai-assist-actions">
        {row.linked_product_id && onOpen && <Button size="small" onClick={() => onOpen(row)}>View product</Button>}
        {row.linked_product_id && row.is_active_offer && onSelect && <Button size="small" disabled={busy} onClick={() => onSelect(row)}>{selectLabel ?? 'Select product'}</Button>}
      </div>
    </li>)}
  </ul>
}
