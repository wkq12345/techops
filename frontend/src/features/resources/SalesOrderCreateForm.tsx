import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { getFormError } from '../auth/form-error'
import { apiClient } from '../../services/api-client'
import { FormPanel } from '../../components/ui/FormPanel'
import { Field } from '../../components/ui/Field'
import { Button } from '../../components/ui/Button'
import type { ProductOption } from './CategoryProductPicker'
import { SalesOrderProductSearch } from './SalesOrderProductSearch'
import { WarehousePicker } from './WarehousePicker'
import type { BuildSaleCandidate } from './PcBuildAgent'
import { CompatibilityFindings } from './HardwareCompatibility'
import { InventoryLocationPicker } from './InventoryLocationPicker'
import { availableInventoryUnitQuery, inventoryLocationQuery, type AvailableInventoryUnit, type InventoryLocationOption } from './inventory-location-queries'

interface Page<T> { data: T[]; next_cursor?: string | null }
interface Customer { id: number; name: string; customer_code: string }
interface OrderItem { key: string; product: ProductOption; warehouseId: string; locationId: string; quantity: string; unitId: string }

const newItem = (product: ProductOption): OrderItem => ({ key: crypto.randomUUID(), product, warehouseId: '', locationId: '', quantity: '1', unitId: '' })
const money = (amount: number) => new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' }).format(amount)

async function list<T>(resource: string): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | null = null
  do {
    const response: Page<T> = (await apiClient.get<Page<T>>(`/api/v1/${resource}`, { params: { per_page: 100, cursor: cursor || undefined } })).data
    rows.push(...response.data); cursor = response.next_cursor ?? null
  } while (cursor)
  return rows
}

export function SalesOrderCreateForm({ onCancel, onCreated, build, product }: { onCancel: () => void; onCreated: () => void; build?: BuildSaleCandidate; product?: ProductOption }) {
  const queryClient = useQueryClient()
  const customers = useQuery({ queryKey: ['order-form', 'customers'], queryFn: () => list<Customer>('customers') })
  const [customerId, setCustomerId] = useState('')
  const [taxPercent, setTaxPercent] = useState('0')
  const [notes, setNotes] = useState('')
  const [approved, setApproved] = useState(false)
  const [items, setItems] = useState<OrderItem[]>(() => {
    if (!build) return product ? [newItem(product)] : []
    return build.items.filter(part => !part.retained).map(part => ({
      ...newItem({ id: part.product_id, sku: part.sku, name: part.name, status: 'active',
        tracking_type: part.tracking_type, selling_price: part.unit_price ?? '0' }),
      quantity: String(part.quantity),
    }))
  })
  const [formError, setFormError] = useState('')

  const updateItem = (key: string, change: Partial<OrderItem>) => {
    setItems(current => current.map(item => item.key === key ? { ...item, ...change } : item))
  }
  const subtotal = items.reduce((sum, item) => sum + Number(item.product.selling_price ?? 0) * Number(item.quantity || 0), 0)
  const taxAmount = subtotal * Number(taxPercent || 0) / 100
  const estimatedTotal = subtotal + taxAmount
  const loading = customers.isLoading
  const loadFailed = customers.isError

  const createOrder = useMutation({
    mutationFn: async () => {
      await apiClient.post('/api/v1/sales-orders', {
        customer_id: customerId ? Number(customerId) : null,
        tax_rate: Number(taxPercent) / 100,
        notes: notes.trim() || null,
        ...(build ? { ai_build_token: build.sale_draft, ai_build_confirmed: approved } : {}),
        items: items.map(item => ({
          product_id: item.product.id,
          warehouse_id: item.warehouseId ? Number(item.warehouseId) : null,
          bin_id: item.locationId ? Number(item.locationId) : null,
          quantity: Number(item.quantity),
          inventory_unit_id: item.unitId ? Number(item.unitId) : null,
        })),
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['resource', 'sales-orders'] })
      await queryClient.invalidateQueries({ queryKey: ['resource', 'inventory'] })
      await queryClient.invalidateQueries({ queryKey: ['catalog', 'inventory-locations'] })
      await queryClient.invalidateQueries({ queryKey: ['catalog', 'available-inventory-units'] })
      onCreated()
    },
    onError: async () => {
      await queryClient.invalidateQueries({ queryKey: ['catalog', 'inventory-locations'] })
      await queryClient.invalidateQueries({ queryKey: ['catalog', 'available-inventory-units'] })
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError('')
    if (build && !approved) { setFormError('Review the AI draft and confirm before creating the order.'); return }
    if (!items.length || items.some(item => !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)) {
      setFormError('Choose a product and a quantity greater than zero for each item.'); return
    }
    if (items.some(item => {
      const tracking = item.product.tracking_type
      return (tracking === 'serial' || tracking === 'imei') && (Number(item.quantity) !== 1 || !item.unitId)
    })) { setFormError('Select one serial or IMEI unit for each serialized item.'); return }
    const demand = new Map<string, number>()
    const selectedUnits = new Set<string>()
    for (const [index, item] of items.entries()) {
      if (item.product.tracking_type === 'none') continue
      const locations = queryClient.getQueryData<InventoryLocationOption[]>(inventoryLocationQuery(item.product.id, Number(item.warehouseId)).queryKey)
      const location = locations?.find(row => String(row.id) === item.locationId)
      if (!location || location.warehouse_id !== Number(item.warehouseId) || location.status !== 'active') { setFormError(`Select an active inventory location for item ${index + 1}.`); return }
      const key = `${item.product.id}:${item.locationId}`
      const quantity = (demand.get(key) ?? 0) + Number(item.quantity)
      demand.set(key, quantity)
      if (quantity > Number(location.available_quantity)) { setFormError(`The combined quantity for ${item.product.name} exceeds available stock at ${location.name}.`); return }
      if (item.unitId) {
        const units = queryClient.getQueryData<AvailableInventoryUnit[]>(availableInventoryUnitQuery(item.product.id, Number(item.warehouseId), Number(item.locationId)).queryKey)
        if (selectedUnits.has(item.unitId) || !units?.some(unit => String(unit.id) === item.unitId && unit.product_id === item.product.id && unit.warehouse_id === Number(item.warehouseId) && unit.bin_id === Number(item.locationId) && unit.status === 'available')) {
          setFormError('Select a different available serial or IMEI unit for each serialized item.'); return
        }
        selectedUnits.add(item.unitId)
      }
    }
    const tax = Number(taxPercent)
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) { setFormError('Tax must be between 0 and 100%.'); return }
    createOrder.mutate()
  }

  return <FormPanel title="Create sales order">
    {loadFailed ? <div className="alert alert-error" role="alert">Could not load customers. <Button size="small" onClick={() => void customers.refetch()}>Retry</Button></div> : null}
    {formError || createOrder.isError ? <div className="alert alert-error" role="alert">{formError || getFormError(createOrder.error)}</div> : null}
    {build && <div className="action-form">
      {!build.verified && <p className="alert alert-warning">Compatibility verification is incomplete. Review the findings before approving.</p>}
      <details><summary>Build compatibility findings</summary><CompatibilityFindings results={build.findings} /></details>
    </div>}
    <form className="sales-order-form" onSubmit={submit} onChange={() => { if (build && approved) setApproved(false) }}>
      <div className="sales-order-customer">
        <Field label="Customer" optional><select value={customerId} onChange={event => setCustomerId(event.target.value)} disabled={loading}><option value="">Walk-in customer</option>{customers.data?.map(customer => <option key={customer.id} value={customer.id}>{customer.customer_code} — {customer.name}</option>)}</select></Field>
      </div>
      <div className="order-items-heading">
        <div className="sales-order-items-title"><h3>Order line items</h3><span>{items.length} {items.length === 1 ? 'item' : 'items'}</span></div>
      </div>
      {!build && <SalesOrderProductSearch disabled={createOrder.isPending} onAdd={product => {
        setFormError('')
        setItems(current => [...current, newItem(product)])
      }} />}
      <div className="sales-order-lines">
        <div className="sales-order-columns" aria-hidden="true">
          <span>Product / SKU</span><span>Warehouse</span><span>Inventory location</span><span>Qty</span><span>Unit (RM)</span><span>Subtotal</span>
        </div>
        {!items.length && <p className="sales-order-empty">No items added.</p>}
        {items.map(item => <SalesOrderItemRow key={item.key} item={item} disabled={loading || createOrder.isPending}
          fixedProduct={Boolean(build)} otherUnitIds={items.filter(other => other.key !== item.key && other.unitId).map(other => other.unitId)}
          onChange={change => updateItem(item.key, change)} onRemove={() => setItems(current => current.filter(row => row.key !== item.key))}
          canRemove={!build} />)}
      </div>
      <div className="sales-order-summary">
        <Field label="Order notes" optional><textarea rows={3} value={notes} onChange={event => setNotes(event.target.value)} /></Field>
        <section className="sales-order-totals" aria-label="Order totals">
          <div><span>Subtotal</span><span>{money(subtotal)}</span></div>
          <div><Field label="Tax (%)"><input type="number" min="0" max="100" step="0.01" value={taxPercent} onChange={event => setTaxPercent(event.target.value)} /></Field><span>{money(taxAmount)}</span></div>
          <div className="sales-order-total"><strong>Estimated total</strong><strong>{money(estimatedTotal)}</strong></div>
        </section>
      </div>
      {build && <label className="ai-sale-confirmation"><input type="checkbox" checked={approved} onChange={event => { event.stopPropagation(); setApproved(event.target.checked) }} /> I reviewed the parts, prices, stock locations and compatibility findings.</label>}
      <div className="order-form-footer sales-order-footer">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!items.length || loading || loadFailed || createOrder.isPending || (Boolean(build) && !approved)}>
          <Check aria-hidden="true" />{createOrder.isPending ? 'Creating\u2026' : 'Create order'}
        </Button>
      </div>
    </form>
  </FormPanel>
}

function SalesOrderItemRow({ item, disabled, fixedProduct, otherUnitIds, onChange, onRemove, canRemove }: {
  item: OrderItem; disabled: boolean; fixedProduct: boolean; otherUnitIds: string[]; onChange: (change: Partial<OrderItem>) => void; onRemove: () => void; canRemove: boolean
}) {
  const serialized = item.product.tracking_type === 'serial' || item.product.tracking_type === 'imei'
  const units = useQuery({ ...availableInventoryUnitQuery(item.product.id, Number(item.warehouseId), Number(item.locationId)), enabled: Boolean(serialized && item.locationId) })
  const availableUnits = units.data?.filter(unit => !otherUnitIds.includes(String(unit.id))) ?? []
  const unitPrice = Number(item.product.selling_price)
  return <div className="sales-order-item">
    <div className="sales-order-product-name">
      <strong>{item.product.name}</strong>
      <span className="sku-cell">{item.product.sku}</span>
    </div>
    <div className="sales-order-stock-field"><WarehousePicker value={item.warehouseId} onChange={warehouseId => onChange({ warehouseId, locationId: '', unitId: '' })}
      disabled={disabled} required={item.product.tracking_type !== 'none'} rememberSelection={false} /></div>
    <div className="sales-order-stock-field"><InventoryLocationPicker warehouseId={Number(item.warehouseId)} productId={item.product.id}
      locationId={item.locationId} onChange={location => onChange({ locationId: location ? String(location.id) : '', unitId: '' })}
      disabled={disabled} stockTracked={item.product.tracking_type !== 'none'} showHint={false} /></div>
    <div className="sales-order-stock-field"><Field label="Quantity" required><input type="number" min="0.001" step="any" value={item.quantity}
      onChange={event => onChange({ quantity: event.target.value })} readOnly={fixedProduct || serialized} required /></Field></div>
    <div className="sales-order-amount"><span>Unit price</span>{money(unitPrice)}</div>
    <div className="sales-order-amount"><span>Line subtotal</span><strong>{money(unitPrice * Number(item.quantity || 0))}</strong></div>
    <div className="sales-order-remove">
      {!fixedProduct && <Button variant="ghost" size="icon" className="remove-item" onClick={onRemove} disabled={!canRemove} aria-label="Remove item"><Trash2 aria-hidden="true" /></Button>}
    </div>
    {serialized && <div className="product-picker sales-order-unit-picker">
      <Field label="Serial / IMEI" required><select value={item.unitId} onChange={event => onChange({ unitId: event.target.value })} required disabled={disabled || !item.locationId || units.isLoading || units.isError}><option value="">{!item.locationId ? 'Choose a location first' : units.isLoading ? 'Loading units…' : 'Select unit'}</option>{availableUnits.map(unit => <option key={unit.id} value={unit.id}>{unit.serial_number || unit.imei}</option>)}</select></Field>
      {units.isError && <div className="picker-feedback" role="alert">Could not load available units.<Button size="small" onClick={() => void units.refetch()}>Retry</Button></div>}
      {item.locationId && units.isSuccess && availableUnits.length === 0 && <div className="picker-feedback" role="status">No unselected units are available at this location.</div>}
    </div>}
  </div>
}
