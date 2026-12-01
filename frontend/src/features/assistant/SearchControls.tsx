import { Field } from '../../components/ui/Field'
import { useCatalog } from '../resources/workflow-utils'
import type { SearchFilters } from '../resources/HardwareSearch'

const hardwareCategories = ['cpu', 'gpu', 'motherboard', 'ram', 'storage', 'psu', 'case']

export function SearchControls({ stockAllowed, fixedCategory }: { stockAllowed: boolean; fixedCategory?: string }) {
  const brands = useCatalog('brands')
  return <details className="ai-assist-search-filters">
    <summary>Search filters</summary>
    <div className="order-form-grid">
      <Field label="Hardware category"><select name="category" defaultValue={fixedCategory ?? ''} disabled={Boolean(fixedCategory)}>
        <option value="">Detect from message</option>{hardwareCategories.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}
      </select></Field>
      <Field label="Business brand"><select name="brand_id"><option value="">Any</option>{brands.data?.map(brand => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select></Field>
      <Field label="Manufacturer"><input name="manufacturer" maxLength={80} /></Field>
      <Field label="Socket"><input name="socket" maxLength={32} /></Field>
      <Field label="Memory type"><input name="memory_type" maxLength={32} /></Field>
      <Field label="Minimum price (MYR)"><input name="min_price" type="number" min={0} max={1_000_000_000} step="0.01" /></Field>
      <Field label="Maximum price (MYR)"><input name="max_price" type="number" min={0} max={1_000_000_000} step="0.01" /></Field>
      <Field label="Minimum specification"><select name="spec_field"><option value="">Detect from message</option><option value="vram_gb">VRAM (GB)</option><option value="capacity_gb">Capacity (GB)</option><option value="cores">CPU cores</option><option value="wattage_w">Wattage (W)</option></select></Field>
      <Field label="Specification minimum"><input name="spec_minimum" type="number" min={0} max={1_000_000_000} step="any" /></Field>
      {stockAllowed && <label><input type="checkbox" name="in_stock" /> In stock only</label>}
    </div>
  </details>
}

export function readSearchControls(form: HTMLFormElement): SearchFilters {
  const values = new FormData(form)
  const filters: SearchFilters = {}
  for (const key of ['category', 'manufacturer', 'socket', 'memory_type'] as const) {
    const value = String(values.get(key) ?? '').trim()
    if (value) filters[key] = value
  }
  for (const key of ['brand_id', 'min_price', 'max_price'] as const) {
    const value = values.get(key)
    if (value) filters[key] = Number(value)
  }
  const spec = values.get('spec_field')
  const minimum = values.get('spec_minimum')
  if (spec && minimum) filters.specs = [{ field: String(spec), minimum: Number(minimum) }]
  if (values.has('in_stock')) filters.in_stock = true
  return filters
}
