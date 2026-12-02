import type { ComponentSelection } from '../assistant/assistant-categories'
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '../../components/ui/Button'
import { Field } from '../../components/ui/Field'
import { StatusBadge } from '../../components/ui/StatusBadge'
import { apiClient } from '../../services/api-client'
import { runTool } from '../assistant/tool-client'
import { getFormError } from '../auth/form-error'
import { optionLabel, useCatalog } from './workflow-utils'

const categories = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'case', 'cooler'] as const
type Category = typeof categories[number]
type Status = 'compatible' | 'incompatible' | 'warning' | 'unknown'
interface Line { id: number; category: Category; value: string; quantity: number }
interface Option { catalogue_id: number | null; product_id: number | null; category: Category; name: string; generic: boolean; price?: string; sku?: string }
interface Finding {
  rule?: string; status: Status; message: string; actual?: unknown; expected?: unknown
  evidence?: Array<{ url?: string; version?: string; reviewed?: { url?: string } | null }>
}
interface Offer { unit_price: string; in_stock: boolean | null; available_quantity: number | null; active: boolean }
interface Item { name: string; catalogue_id: number | null; product_id: number | null; quantity: number; offer: Offer | null }
interface Pricing { mapped_subtotal: string; complete: boolean; unpriced_lines: number }
interface Result { status: Status; verified: boolean; results: Finding[]; items: Item[]; pricing: Pricing }
interface Alternative { status: Status; verified: boolean; item: Item; pricing: Pricing; issues: Finding[] }
const root = '/api/v1/hardware-compatibility'
const optionKey = (item: Pick<Item, 'product_id' | 'catalogue_id'>) => item.product_id ? `product:${item.product_id}` : `catalogue:${item.catalogue_id}`
const safeUrl = (url?: string) => url?.startsWith('https://') ? url : undefined

export function CompatibilityFindings({ results }: { results: Finding[] }) {
  const groups = [
    ['incompatible', 'Incompatibilities'], ['warning', 'Warnings'],
    ['unknown', 'Unknown or unverified'], ['compatible', 'Verified checks'],
  ] as const
  return <>{groups.map(([status, label]) => {
    const findings = results.filter(rule => rule.status === status)
    if (!findings.length) return null
    return <section key={status}><h4>{label}</h4><ul className="compatibility-findings">{findings.map((rule, index) => <li key={rule.rule ?? index}>
    <StatusBadge status={rule.status}/>{' '}{rule.rule && <strong>{rule.rule.replaceAll('_', ' ')}</strong>}
    <p className={`compatibility-line compatibility-line--${rule.status}`}>{rule.message}</p>
    {(rule.actual != null || rule.expected != null) && <p>Actual {rule.actual == null ? 'unknown' : JSON.stringify(rule.actual)} · Expected {rule.expected == null ? 'unknown' : JSON.stringify(rule.expected)}</p>}
    {[...new Set(rule.evidence?.flatMap(item => [safeUrl(item.url), safeUrl(item.reviewed?.url)]).filter((url): url is string => Boolean(url)))].map((url, index) =>
      <a key={url} href={url} target="_blank" rel="noopener noreferrer">Source {index + 1}{' '}</a>)}
  </li>)}</ul></section>
  })}</>
}

function OfferDetails({ item }: { item: Item }) {
  const offer = item.offer
  return <>{item.name} × {item.quantity} · {offer
    ? `RM ${offer.unit_price} · ${!offer.active ? 'Inactive' : offer.in_stock === null ? 'Availability unknown' : offer.in_stock ? `${offer.available_quantity} available` : 'Insufficient stock'}`
    : item.product_id ? 'Unmapped business product' : 'Catalogue reference'}</>
}

export function HardwareCompatibility({ stockAllowed, initial, onApply, onValidated, orchestrated = false }: {
  orchestrated?: boolean
  onValidated?: (items: ComponentSelection[]) => void
  stockAllowed: boolean; initial?: ComponentSelection[]; onApply?: (components: ComponentSelection[]) => void
}) {
  const [lines, setLines] = useState<Line[]>(() => initial?.length ? initial.map((line, index) => ({
    id: index + 1, category: (line.category === 'ssd' ? 'storage' : line.category) as Category,
    value: `product:${line.product_id}`, quantity: line.quantity,
  })) : [{ id: 1, category: 'cpu', value: '', quantity: 1 }])
  const [bios, setBios] = useState('')
  const [scope, setScope] = useState<'build' | 'relationships'>('build')
  const [budget, setBudget] = useState('')
  const [inStock, setInStock] = useState(false)
  const [replaceId, setReplaceId] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [alternatives, setAlternatives] = useState<Alternative[] | null>(null)
  const options = useQuery({ queryKey: ['hardware-compatibility-options'], queryFn: async () => (await apiClient.get<{ data: Option[] }>(`${root}/options`)).data.data })
  const hasCooler = lines.some(line => line.category === 'cooler')
  const localProducts = useCatalog('products', hasCooler)
  const localCategories = useCatalog('categories', hasCooler)
  const coolerCategoryIds = new Set(localCategories.data?.filter(row => /cooler|cooling/i.test(row.name ?? '')).map(row => row.id))
  const coolers = localProducts.data?.filter(row => row.status === 'active' && coolerCategoryIds.has(row.category_id ?? 0))
  const payload = () => ({
    items: lines.map(line => ({
      ...(line.value.startsWith('product:') ? { product_id: Number(line.value.slice(8)) } : { catalogue_id: Number(line.value.slice(10)) }),
      category: line.category, quantity: line.quantity,
    })),
    bios_version: bios || null, scope,
  })
  const validation = useMutation({ mutationFn: async () => orchestrated ? runTool<Result>('validate_compatibility', payload()) : (await apiClient.post<{ data: Result }>(`${root}/validate`, payload())).data.data, onSuccess: result => {
    setResult(result)
    onValidated?.(payload().items.filter(item => 'product_id' in item).map(item => ({
      product_id: item.product_id!, category: item.category, quantity: item.quantity,
    })))
  } })
  const recommend = useMutation({
    mutationFn: async () => {
      const args = { ...payload(), replace_index: lines.findIndex(line => String(line.id) === replaceId), in_stock: stockAllowed && inStock, max_budget: budget === '' ? null : Number(budget) }
      return orchestrated ? runTool<Alternative[]>('find_alternatives', args) : (await apiClient.post<{ data: Alternative[] }>(`${root}/alternatives`, args)).data.data
    },
    onSuccess: setAlternatives,
  })
  const ready = lines.length > 0 && lines.every(line => line.value && Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 24)
  const busy = validation.isPending || recommend.isPending
  function change(next: Line[]) {
    const board = (rows: Line[]) => rows.filter(line => line.category === 'motherboard').map(line => line.value).join(',')
    if (board(lines) !== board(next)) setBios('')
    setLines(next)
    setResult(null)
    setAlternatives(null)
    validation.reset()
    recommend.reset()
    if (!next.some(line => String(line.id) === replaceId)) setReplaceId('')
  }

  return <div className="action-form">
    <p>Check a configuration before saving a business build. Catalogue references carry no offer price or stock.</p>
    {options.isLoading && <p role="status">Loading hardware choices…</p>}
    {options.isError && <div role="alert" className="alert alert-error">{getFormError(options.error)} <Button onClick={() => void options.refetch()}>Retry</Button></div>}
    <form onSubmit={event => { event.preventDefault(); if (ready && !busy) { setResult(null); validation.mutate() } }}>
      <fieldset disabled={busy} className="compatibility-fields">
        <div className="order-form-grid">
          <Field label="Check type"><select value={scope} onChange={event => { setScope(event.target.value as typeof scope); change(lines) }}><option value="build">Full configuration</option><option value="relationships">Selected relationships</option></select></Field>
          <Field label="Installed BIOS version"><input value={bios} maxLength={64} onChange={event => { setBios(event.target.value); change(lines) }} /></Field>
        </div>
        {lines.map((line, index) => <div className="order-item-row purchase-line" key={line.id}>
          <Field label={`Category ${index + 1}`}><select value={line.category} onChange={event => change(lines.map(row => row.id === line.id ? { ...row, category: event.target.value as Category, value: '' } : row))}>
            {categories.map(category => <option key={category} value={category}>{category.toUpperCase()}</option>)}
          </select></Field>
          <Field label={`Component ${index + 1}`} required>
            {line.category === 'cooler'
              ? <select value={line.value} onChange={event => change(lines.map(row => row.id === line.id ? { ...row, value: event.target.value } : row))} required>
                <option value="">{localProducts.isError || localCategories.isError ? 'Unable to load cooler products' : (coolers?.length ? 'Select cooler product' : 'No cooler products found')}</option>
                {coolers?.map(item => <option key={item.id} value={`product:${item.id}`}>{optionLabel(item)}</option>)}
              </select>
              : <select value={line.value} onChange={event => change(lines.map(row => row.id === line.id ? { ...row, value: event.target.value } : row))} required>
                <option value="">Select component</option>{options.data?.filter(item => item.category === line.category).map(item => <option key={optionKey(item)} value={optionKey(item)}>{item.name}{item.generic ? ' · GPU family' : ''}{item.product_id ? ` · ${item.sku} · RM ${item.price}` : ' · Catalogue reference'}</option>)}
              </select>}
          </Field>
          <Field label={`Quantity ${index + 1}`} required><input type="number" min={1} max={24} value={line.quantity || ''} required onChange={event => change(lines.map(row => row.id === line.id ? { ...row, quantity: Number(event.target.value) } : row))} /></Field>
          <Button size="small" onClick={() => change(lines.filter(row => row.id !== line.id))} aria-label={`Remove component ${index + 1}`}>Remove</Button>
        </div>)}
        <div className="order-items-heading">
          <Button disabled={lines.length >= 24} onClick={() => change([...lines, { id: Math.max(0, ...lines.map(line => line.id)) + 1, category: 'cpu', value: '', quantity: 1 }])}>Add component</Button>
          <Button type="submit" variant="primary" disabled={!ready || busy}>{validation.isPending ? 'Checking…' : 'Validate configuration'}</Button>
        </div>
      </fieldset>
    </form>
    {validation.isError && <div role="alert" className="alert alert-error">{getFormError(validation.error)}</div>}
    {result && <section className="compatibility-results">
      <h3>Configuration <StatusBadge status={result.status} /></h3>
      {!result.verified && <p>Full configuration verification is pending. Review the checks below.</p>}
      <p>Mapped subtotal RM {result.pricing.mapped_subtotal}{result.pricing.complete ? '' : ` · ${result.pricing.unpriced_lines} unpriced lines`}</p>
      <ul>{result.items.map((item, index) => <li key={index}><OfferDetails item={item}/></li>)}</ul>
      <CompatibilityFindings results={result.results} />
      {onApply && result.status !== 'incompatible' && lines.every(line => line.value.startsWith('product:')) && <Button size="small"
        onClick={() => onApply(lines.map(line => ({ product_id: Number(line.value.slice(8)), category: line.category, quantity: line.quantity })))}>
        Apply checked parts to PC Builder
      </Button>}
      <div className="order-form-grid">
        <Field label="Component to replace"><select value={replaceId} onChange={event => { setReplaceId(event.target.value); setAlternatives(null) }}>
          <option value="">Select a line</option>{lines.map((line, index) => <option key={line.id} value={line.id}>{result.items[index]?.name}</option>)}
        </select></Field>
        <Field label="Maximum mapped build budget (RM)"><input type="number" min={0} max={1_000_000_000} step=".01" value={budget} onChange={event => { setBudget(event.target.value); setAlternatives(null) }} /></Field>
      </div>
      {stockAllowed && <label><input type="checkbox" checked={inStock} onChange={event => { setInStock(event.target.checked); setAlternatives(null) }} /> Replacement in stock</label>}
      <div><Button disabled={!replaceId || busy || Number(budget) < 0 || Number(budget) > 1_000_000_000} onClick={() => { setAlternatives(null); recommend.mutate() }}>{recommend.isPending ? 'Checking replacements…' : 'Find replacements'}</Button></div>
      {recommend.isError && <div role="alert" className="alert alert-error">{getFormError(recommend.error)}</div>}
      {alternatives && (alternatives.length ? <ul>{alternatives.map(row => <li key={optionKey(row.item)}>
        <OfferDetails item={row.item} /> · <StatusBadge status={row.status} />
        <p>Mapped subtotal RM {row.pricing.mapped_subtotal}{row.verified ? '' : ' · Verification pending'}</p>
        {row.issues.length > 0 && <p>{row.issues.map(issue => issue.rule?.replaceAll('_', ' ') ?? issue.message).join(', ')}</p>}
        <Button size="small" onClick={() => change(lines.map(line => String(line.id) === replaceId ? { ...line, value: optionKey(row.item) } : line))}>Use replacement</Button>
      </li>)}</ul> : <p role="status">No replacement meets the selected constraints.</p>)}
    </section>}
  </div>
}

