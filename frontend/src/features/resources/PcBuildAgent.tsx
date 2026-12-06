import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '../../components/ui/Button'
import { Field } from '../../components/ui/Field'
import { StatusBadge } from '../../components/ui/StatusBadge'
import { apiClient } from '../../services/api-client'
import { runTool } from '../assistant/tool-client'
import { getFormError } from '../auth/form-error'
import { CompatibilityFindings } from './HardwareCompatibility'

const root = '/api/v1/pc-build-agent'
const categories = ['cpu', 'motherboard', 'ram', 'gpu', 'psu', 'case', 'storage'] as const
type Category = typeof categories[number]
type Findings = Parameters<typeof CompatibilityFindings>[0]['results']
interface Manufacturer { category: Category; name: string; required: boolean }
export interface Requirements {
  max_budget?: number
  currency?: string
  usage?: string
  in_stock?: boolean
  min_ram_gb?: number
  min_storage_gb?: number
  min_vram_gb?: number
  manufacturers?: Manufacturer[]
  retained_ids?: number[]
  required_ids?: number[]
  preferences?: string
}
export interface Intake {
  status: string
  questions: string[]
  requirements?: Requirements
  steps: ToolStep[]
}
interface ToolStep { tool: string; summary: string; status: string; duration_ms: number }
interface Line {
  product_id: number; name: string; category: string; quantity: number; retained: boolean; sku: string; tracking_type: string
  unit_price: string | null; in_stock: boolean | null; specifications?: Record<string, unknown>
}
export interface Candidate {
  status: string; verified: boolean; total: string; items: Line[]; sale_draft?: string
  findings: Findings; technical_evidence?: Array<{ id: number; title: string; url: string }>
}
export type BuildSaleCandidate = Candidate & { sale_draft: string }
export interface Plan {
  status: string; message: string; steps: ToolStep[]; search_limited?: boolean; preference_note?: string
  quotation?: Candidate
  alternatives?: Candidate[]
}
interface Offer { product_id: number | null; name: string; sku?: string; category: string; price?: string }

function Quote({ candidate }: { candidate: Candidate }) {
  return <>
    <p><strong>Purchase subtotal RM {candidate.total}</strong> · <StatusBadge status={candidate.status} /></p>
    {!candidate.verified && <p>Compatibility verification is incomplete.</p>}
    <ul className="ai-component-list">{candidate.items.map(item => <li key={item.product_id}>
      {item.category.toUpperCase()} · {item.name} × {item.quantity} · {item.retained
        ? 'Retained' : `RM ${item.unit_price} · ${item.in_stock === null ? 'Stock unknown' : item.in_stock ? 'In stock' : 'Out of stock'}`}
      {item.specifications && <details><summary>Specifications for {item.name}</summary><dl>
        {Object.entries(item.specifications).map(([key, value]) => <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{value == null ? 'Unknown' : typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>)}
      </dl></details>}
    </li>)}</ul>
  </>
}

export async function extractBuildRequirements(message: string, signal: AbortSignal) {
  return (await apiClient.post<{ data: Intake }>(`${root}/intake`, { request: message }, { timeout: 22_000, signal })).data.data
}

export interface BuildDraft { items: Candidate['items']; budget?: number }

export function PcBuildAgent({ intake, onSaleDraft, onBuildDraft, onValidate, onPreview, onBusyChange, orchestrated = false, stale = false, locked = false }: {
  intake: Intake
  onSaleDraft?: (candidate: BuildSaleCandidate) => void
  onBuildDraft?: (build: BuildDraft) => void
  onBusyChange?: (busy: boolean) => void
  orchestrated?: boolean
  stale?: boolean
  locked?: boolean
  onPreview?: (requirements: Requirements, candidate?: Candidate) => void
  onValidate?: (candidate: Candidate) => void
}) {
  const [requirements, setRequirements] = useState<Requirements>({ currency: 'MYR', ...intake.requirements })
  const [confirmed, setConfirmed] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(true)
  const [alternative, setAlternative] = useState<number | null>(null)
  const options = useQuery({
    queryKey: ['pc-build-agent-offers'],
    queryFn: async () => (await apiClient.get<{ data: Offer[] }>('/api/v1/hardware-compatibility/options')).data.data.filter(item => item.product_id),
  })
  const plan = useMutation({
    mutationFn: async () => orchestrated ? runTool<Plan>('generate_pc_build', { requirements, confirmed }) : (await apiClient.post<{ data: Plan }>(`${root}/plan`, { requirements, confirmed }, { timeout: 22_000 })).data.data,
    onSuccess: result => onPreview?.(requirements, result.quotation),
  })
  const busy = plan.isPending
  useEffect(() => { if (!stale) { onBusyChange?.(busy); return () => onBusyChange?.(false) } }, [busy, onBusyChange, stale])
  const candidate = alternative === null ? plan.data?.quotation : plan.data?.alternatives?.[alternative]
  const canTransfer = !stale && !locked && candidate?.sale_draft && candidate.items.some(item => !item.retained)
    && candidate.items.every(item => item.retained || item.in_stock === true)

  function edit(next: Partial<Requirements>) {
    setRequirements(current => ({ ...current, ...next }))
    setConfirmed(false)
    plan.reset()
  }

  if (intake.status === 'restricted') return <p role="alert">This request could not be used to plan a build. Start with PC requirements such as usage and budget.</p>

  return <div className="ai-assist-build ai-form-controls">
    <section className="ai-assist-card" aria-label="Build requirements">
    {stale && <p className="muted-text">A newer build request is available below.</p>}
    {intake.questions.map(question => <p key={question}>{question}</p>)}
    {intake.status === 'manual_review' && <p className="alert alert-warning" role="status">Local extraction is unavailable. Enter requirements to continue.</p>}
    {!reviewOpen && <Button size="small" onClick={() => setReviewOpen(true)}>Edit requirements</Button>}
    <form hidden={!reviewOpen} onSubmit={event => {
      event.preventDefault()
      if (confirmed && !busy && !stale && !locked) { setAlternative(null); plan.mutate(undefined, { onSuccess: () => setReviewOpen(false) }) }
    }}>
      <fieldset disabled={busy || stale || locked} className="compatibility-fields">
        <h4>Review requirements</h4>
        <div className="order-form-grid">
          <Field label="Maximum budget (MYR)" required><input required type="number" min="0.01" max="1000000" step="0.01"
            value={requirements.max_budget ?? ''} onChange={event => edit({ max_budget: event.target.value ? Number(event.target.value) : undefined })} /></Field>
          <Field label="Extracted currency"><select value={requirements.currency === 'MYR' ? 'MYR' : ''}
            onChange={() => edit({ currency: 'MYR' })}><option value="">Confirm MYR</option><option>MYR</option></select></Field>
          <Field label="Primary usage" required><input required maxLength={120} value={requirements.usage ?? ''} onChange={event => edit({ usage: event.target.value })} /></Field>
          <Field label="Stock requirement" required><select required value={requirements.in_stock === undefined ? '' : String(requirements.in_stock)}
            onChange={event => edit({ in_stock: event.target.value === '' ? undefined : event.target.value === 'true' })}>
            <option value="">Select stock policy</option><option value="true">Purchased parts must be in stock</option><option value="false">Allow out-of-stock parts</option>
          </select></Field>
        </div>
        <details open={Boolean(requirements.min_ram_gb || requirements.min_storage_gb || requirements.min_vram_gb || requirements.required_ids?.length || requirements.retained_ids?.length || requirements.manufacturers?.length)}>
        <summary>Specifications and component preferences</summary>
        <div className="order-form-grid">
          {([['min_ram_gb', 'Minimum RAM (GB)', 4096], ['min_storage_gb', 'Minimum storage (GB)', 100000],
            ['min_vram_gb', 'Minimum VRAM (GB)', 192]] as const).map(([field, label, max]) =>
            <Field key={field} label={label}><input type="number" min={1} max={max} value={requirements[field] ?? ''}
              onChange={event => edit({ [field]: event.target.value ? Number(event.target.value) : undefined })} /></Field>)}
          <Field label="Other preferences for review"><input maxLength={200} value={requirements.preferences ?? ''} onChange={event => edit({ preferences: event.target.value })} /></Field>
          {(['retained_ids', 'required_ids'] as const).map(field => <Field key={field} label={field === 'retained_ids' ? 'Retain owned products' : 'Require purchased products'}>
            <select multiple size={3} value={(requirements[field] ?? []).map(String)}
              onChange={event => edit({ [field]: Array.from(event.target.selectedOptions, option => Number(option.value)) })}>
              {requirements[field]?.filter(id => !options.data?.some(item => item.product_id === id)).map(id =>
                <option key={id} value={id}>Unresolved product ID {id}</option>)}
              {options.data?.map(item => <option key={item.product_id} value={item.product_id ?? ''}>{item.category.toUpperCase()} · {item.name} · {item.sku}</option>)}
            </select>
          </Field>)}
        </div>
        {options.isError && <p role="alert">Could not load business products.</p>}
        {(requirements.manufacturers ?? []).map((rule, index) => {
          const update = (next: Partial<Manufacturer>) => edit({ manufacturers: requirements.manufacturers?.map((row, i) => i === index ? { ...row, ...next } : row) })
          return <div key={index} className="order-item-row purchase-line">
            <Field label={`Manufacturer category ${index + 1}`}><select value={rule.category} onChange={event => update({ category: event.target.value as Category })}>
              {categories.map(category => <option key={category}>{category}</option>)}
            </select></Field>
            <Field label={`Manufacturer name ${index + 1}`} required><input required maxLength={60} value={rule.name} onChange={event => update({ name: event.target.value })} /></Field>
            <label><input type="checkbox" checked={rule.required} onChange={event => update({ required: event.target.checked })} /> Required</label>
            <Button onClick={() => edit({ manufacturers: requirements.manufacturers?.filter((_, i) => i !== index) })}>Remove</Button>
          </div>
        })}
        <div className="ai-assist-actions">
          <Button disabled={(requirements.manufacturers?.length ?? 0) >= 14} onClick={() => edit({ manufacturers: [...(requirements.manufacturers ?? []), { category: 'cpu', name: '', required: false }] })}>Add manufacturer</Button>
        </div>
        </details>
        <div className="ai-assist-actions">
          <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I reviewed these requirements</label>
          <Button variant="primary" type="submit" disabled={!confirmed || requirements.currency !== 'MYR'}>Generate build preview</Button>
        </div>
      </fieldset>
    </form>
    </section>
    <section className="ai-assist-build-preview" aria-label="Build preview">
    {plan.isPending && <p role="status">Checking inventory, prices and compatibility…</p>}
    {!reviewOpen && confirmed && !stale && <Button size="small" disabled={busy || locked} onClick={() => { setAlternative(null); plan.mutate() }}>Regenerate configuration</Button>}
    {plan.isError && <div role="alert" className="alert alert-error">{getFormError(plan.error)}</div>}
    {plan.data && <section className="compatibility-results ai-build-results">
      <h3>Build result</h3><p role="status">{plan.data.message}</p>
      {plan.data.search_limited && <p>Search stopped at its configured limit. Other candidates may exist.</p>}
      {plan.data.preference_note && <p>{plan.data.preference_note}</p>}
      {candidate && <>
        <h3>Quotation draft preview</h3><p>Purchase subtotal before tax and fees. Availability and prices can change.</p>
        <Quote candidate={candidate} />
        {requirements.max_budget != null && <p>Remaining budget RM {(requirements.max_budget - Number(candidate.total)).toFixed(2)}</p>}
        <div className="ai-assist-actions">
          {onBuildDraft && !stale && !locked && <Button size="small" onClick={() => onBuildDraft({ items: candidate.items, budget: requirements.max_budget })}>Apply to PC Builder</Button>}
          {onValidate && !locked && <Button size="small" onClick={() => onValidate(candidate)}>Validate or replace components</Button>}
        </div>
        {(candidate.technical_evidence ?? []).filter(source => source.url.startsWith('https://')).map(source =>
          <p key={source.id}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></p>)}
        <details><summary>Compatibility findings</summary><CompatibilityFindings results={candidate.findings} /></details>
        {onSaleDraft && canTransfer && <Button variant="primary" onClick={() => onSaleDraft({ ...candidate, sale_draft: candidate.sale_draft! })}>Use selected build in sales draft</Button>}
      </>}
      {!!plan.data.alternatives?.length && <div className="resource-actions">
        {alternative !== null && <Button disabled={stale || locked || busy} onClick={() => { setAlternative(null); onPreview?.(requirements, plan.data?.quotation) }}>Select recommended build</Button>}
        {plan.data.alternatives.map((replacement, index) => <Button key={index} disabled={stale || locked || busy || alternative === index} onClick={() => { setAlternative(index); onPreview?.(requirements, replacement) }}>
          Select alternative {index + 1} (RM {replacement.total})
        </Button>)}
      </div>}
    </section>}
    {(intake.steps?.length > 0 || plan.data) && <details><summary>Execution summary</summary><ul>
      {[...(intake.steps ?? []), ...(plan.data?.steps ?? [])].map((step, index) => <li key={index}>{step.summary} · {step.status} · {step.duration_ms} ms</li>)}
    </ul></details>}
    </section>
  </div>
}
