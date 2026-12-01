import { useInModal } from '../../components/ui/Modal'
import type { ComponentSelection } from '../assistant/assistant-categories'
import { useAiAssist } from '../assistant/AiAssistProvider'
import type { BuildDraft } from './PcBuildAgent'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { apiClient } from '../../services/api-client'
import { getFormError } from '../auth/form-error'
import { Choice, useCatalog } from './workflow-utils'
import { FormPanel } from '../../components/ui/FormPanel'
import { Field } from '../../components/ui/Field'
import { Button } from '../../components/ui/Button'
import { PcBuildCompatibility } from './PcBuildCompatibility'
import { editablePcBuild } from './pc-build-utils'
import { CategoryProductPicker, type ProductOption } from './CategoryProductPicker'

const componentTypes = ['cpu', 'motherboard', 'ram', 'gpu', 'ssd', 'psu', 'case', 'cooler', 'other']
interface Line { key: string; productId: string; componentType: string; categoryId: string; product?: ProductOption; quantity: string }
const newLine = (): Line => ({ key: crypto.randomUUID(), productId: '', componentType: '', categoryId: '', quantity: '1' })
interface BuildRecord extends Record<string, unknown> {
  id: number; customer_id?: number | null; budget?: string | number | null; notes?: string | null
  items: Array<{ id: number; product_id: number; component_type: string; quantity: string | number }>
}

export function PcBuildEditForm({ id, onCancel, onSaved }: { id: number; onCancel: () => void; onSaved: () => void }) {
  const detail = useQuery({ queryKey: ['detail', 'pc-builds', id], queryFn: async () => (await apiClient.get<{ data: BuildRecord }>(`/api/v1/pc-builds/${id}`)).data.data })
  if (detail.isLoading) return <div className="table-state">Loading build…</div>
  if (detail.isError || !detail.data) return <div className="alert alert-error" role="alert">Could not load this build. <Button onClick={() => void detail.refetch()}>Retry</Button></div>
  if (!editablePcBuild(detail.data)) return <><div className="alert alert-warning">Only unlinked draft builds with no reserved components can be edited or deleted.</div><PcBuildCompatibility buildId={id} /></>
  return <PcBuildCreateForm key={id} initial={detail.data} onCancel={onCancel} onSaved={onSaved} />
}

export function PcBuildCreateForm({ initial, draft, checkedParts, product, onCancel, onSaved }: {
  initial?: BuildRecord; draft?: BuildDraft; checkedParts?: ComponentSelection[]; product?: { product: ProductOption; category: string }; onCancel: () => void; onSaved: () => void
}) {
  const assistant = useAiAssist()
  const overlay = useInModal()
  const customers = useCatalog('customers')
  const categories = useCatalog('categories')
  const client = useQueryClient()
  const [customerId, setCustomerId] = useState(initial?.customer_id ? String(initial.customer_id) : '')
  const [budget, setBudget] = useState(String(initial?.budget ?? draft?.budget ?? ''))
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [lines, setLines] = useState<Line[]>(() => {
    if (initial?.items.length) return initial.items.map(item => ({ ...newLine(), productId: String(item.product_id), componentType: item.component_type, quantity: String(item.quantity) }))
    if (checkedParts?.length) return checkedParts.map(item => ({
      ...newLine(), productId: String(item.product_id), componentType: item.category === 'storage' ? 'ssd' : item.category,
      quantity: String(item.quantity),
    }))
    if (draft?.items.length) return draft.items.map(item => ({
      ...newLine(), productId: String(item.product_id), componentType: item.category === 'storage' ? 'ssd' : item.category,
      quantity: String(item.quantity),
      product: { id: item.product_id, name: item.name, sku: item.sku, status: 'active', tracking_type: item.tracking_type, selling_price: item.unit_price ?? '' },
    }))
    return [product ? { ...newLine(), productId: String(product.product.id), product: product.product,
      componentType: product.category === 'storage' ? 'ssd' : product.category, categoryId: String(product.product.category_id ?? '') } : newLine()]
  })
  const [error, setError] = useState('')
  const update = (key: string, change: Partial<Line>) => setLines(current => current.map(line => line.key === key ? { ...line, ...change } : line))
  const save = useMutation({
    mutationFn: async () => {
      const payload = { customer_id: customerId ? Number(customerId) : null, budget: budget ? Number(budget) : null, notes: notes || null, items: lines.map(line => ({ product_id: Number(line.productId), component_type: line.componentType, quantity: Number(line.quantity) })) }
      return initial ? apiClient.put(`/api/v1/pc-builds/${initial.id}`, payload) : apiClient.post('/api/v1/pc-builds', payload)
    },
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['resource', 'pc-builds'] }); await client.invalidateQueries({ queryKey: ['detail', 'pc-builds'] }); onSaved() },
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const types = lines.map(line => line.componentType)
    if (lines.length === 0 || lines.some(line => !line.productId || !line.componentType || Number(line.quantity) <= 0) || new Set(types).size !== types.length) { setError('Choose a product and a unique component type for each line.'); return }
    setError(''); save.mutate()
  }
  const customerOptions = customers.data ?? []
  const selectableCustomers = customerId && !customerOptions.some(row => String(row.id) === customerId) ? [{ id: Number(customerId), name: `Customer #${customerId}` }, ...customerOptions] : customerOptions
  return <FormPanel title={initial ? 'Edit PC build' : 'Create PC build'}>
    {assistant?.allowed.includes('compatibility') && <Button size="small" disabled={!lines.some(line => line.productId && line.componentType && line.componentType !== 'other')} onClick={() => assistant.show('compatibility', {
      label: initial?.number ? String(initial.number) : 'Current PC build draft', overlay,
      components: lines.filter(line => line.productId && line.componentType && line.componentType !== 'other')
        .map(line => ({ product_id: Number(line.productId), category: line.componentType, quantity: Number(line.quantity) })),
    })}>Check current components</Button>}
    {(customers.isError || categories.isError) && <div className="alert alert-error" role="alert">Could not load customers, categories or the component catalog. <Button onClick={() => { void customers.refetch(); void categories.refetch() }}>Retry</Button></div>}
    {(error || save.isError) && <div className="alert alert-error" role="alert">{error || getFormError(save.error)}</div>}
    <form onSubmit={submit}><div className="order-form-grid">
      <Choice label="Customer" value={customerId} onChange={setCustomerId} rows={selectableCustomers} />
      <Field label="Budget"><input type="number" min="0" step="0.01" value={budget} onChange={event => setBudget(event.target.value)} /></Field>
      <Field label="Requirements / notes"><textarea rows={2} value={notes} onChange={event => setNotes(event.target.value)} /></Field>
    </div><div className="order-items-heading"><h3>Components</h3><button className="button page-button" type="button" onClick={() => setLines(current => [...current, newLine()])}><Plus /> Add component</button></div>
      <div className="order-items">{lines.map(line => <div className="order-item-row purchase-line" key={line.key}>
        <Field label="Component type" required><select value={line.componentType} onChange={event => update(line.key, { componentType: event.target.value, categoryId: '', productId: '', product: undefined })} required><option value="">Select type</option>{line.componentType && !componentTypes.includes(line.componentType) && <option value={line.componentType}>{line.componentType}</option>}{componentTypes.map(type => <option key={type} value={type}>{type.toUpperCase()}</option>)}</select></Field>
        <div className="order-form-grid"><CategoryProductPicker categoryId={line.categoryId} productId={line.productId} selected={line.product}
          disabled={save.isPending} hardwareCategory={line.componentType === 'ssd' ? 'storage' : ['cpu', 'motherboard', 'ram', 'gpu', 'psu', 'case'].includes(line.componentType) ? line.componentType : undefined}
          eligible={product => product.tracking_type !== 'none' && filterBuildProducts([product], categories.data ?? [], line.componentType).length > 0}
          onCategoryChange={categoryId => update(line.key, { categoryId, productId: '', product: undefined })}
          onProductChange={product => update(line.key, { productId: product ? String(product.id) : '', product })} /></div>
        <Field label="Quantity" required><input type="number" min="0.001" step="any" value={line.quantity} onChange={event => update(line.key, { quantity: event.target.value })} required /></Field>
        <button className="icon-button remove-item" type="button" onClick={() => setLines(current => current.filter(item => item.key !== line.key))} disabled={lines.length === 1} aria-label="Remove component"><Trash2 /></button>
      </div>)}</div>
      <div className="order-form-footer"><span /><div><button className="button page-button" type="button" onClick={onCancel}>Cancel</button><button className="button compact-button" type="submit" disabled={save.isPending || customers.isLoading || customers.isError}>{save.isPending ? 'Saving…' : initial ? 'Save changes' : 'Create build'}</button></div></div>
    </form>
    {initial && <PcBuildCompatibility buildId={initial.id} showSaveHint />}
  </FormPanel>
}

function filterBuildProducts(products: Array<{ id: number; category_id?: number | null; status?: string; tracking_type?: string }>, categories: Array<{ id: number; name?: string; parent_id?: number | null }>, type: string) {
  const terms: Record<string, string[]> = { cpu: ['cpu', 'processor'], motherboard: ['motherboard', 'mainboard'], ram: ['ram', 'memory'], gpu: ['gpu', 'graphics'], ssd: ['ssd', 'storage'], psu: ['psu', 'power supply'], case: ['case', 'chassis'], cooler: ['cooler', 'cooling'] }
  const aliases = terms[type]
  if (!aliases) return products
  const categoryById = new Map(categories.map(category => [category.id, category]))
  const matching = new Set(categories.filter(category => {
    const names = [category.name ?? '']
    let parent = categoryById.get(Number(category.parent_id))
    const visited = new Set([category.id])
    while (parent && !visited.has(parent.id)) { names.push(parent.name ?? ''); visited.add(parent.id); parent = categoryById.get(Number(parent.parent_id)) }
    const label = names.join(' ').toLocaleLowerCase()
    return aliases.some(alias => label.includes(alias))
  }).map(category => category.id))
  if (!matching.size) return products
  const descendants = new Set(matching)
  let changed = true
  while (changed) { changed = false; for (const category of categories) if (category.parent_id && descendants.has(category.parent_id) && !descendants.has(category.id)) { descendants.add(category.id); changed = true } }
  return products.filter(product => product.category_id != null && descendants.has(product.category_id))
}
