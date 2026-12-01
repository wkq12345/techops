import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Navigate } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { DataTable } from '../../components/ui/DataTable'
import { Modal } from '../../components/ui/Modal'
import { TablePagination } from '../../components/ui/TablePagination'
import { PageHeader } from '../../components/ui/PageHeader'
import { apiClient } from '../../services/api-client'
import { getFormError } from '../auth/form-error'
import { useCurrentUser } from '../auth/use-current-user'
import { CategoryProductPicker, type ProductOption } from './CategoryProductPicker'

const endpoint = '/api/v1/hardware-catalogue'
const categories = ['cpu', 'gpu', 'motherboard', 'ram', 'storage', 'psu', 'case']
interface Listing { data: Array<Record<string, unknown>>; current_page: number; last_page: number; total: number }
interface HardwareDetail {
  part: { name: string; category: string; generic: boolean; specs: Record<string, unknown>; original: Record<string, unknown>; evidence?: { verified_at?: string; source_check?: string; reviewed?: { url: string; reviewed_at: string; fields: string[] } } }
  source: { name: string; version: string; url: string; license: string; acquired_on: string; sha256: string }
  products: Array<{ id: number; name: string; sku: string; status: string; mapped_at: string }>
}

export function HardwareCataloguePage() {
  const current = useCurrentUser()
  const can = (key: string) => current.data?.roles.some(role => ['admin', 'super-admin'].includes(role)) || current.data?.permissions.includes(key)
  const allowed = Boolean(can('products.view'))
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [mapping, setMapping] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [detail, setDetail] = useState<number>()
  const rows = useQuery({ queryKey: ['hardware-catalogue', search, category, mapping, page, pageSize], enabled: allowed,
    queryFn: async () => (await apiClient.get<Listing>(endpoint, {
      params: { search: search || undefined, category: category || undefined, mapping: mapping || undefined, page, per_page: pageSize },
    })).data,
  })
  const lastPage = rows.data?.last_page
  useEffect(() => {
    if (lastPage != null && page > lastPage) setPage(lastPage)
  }, [lastPage, page])

  if (current.isLoading) return <p role="status">Loading access…</p>
  if (!allowed) return <Navigate to="/dashboard" replace />

  return <main className="dashboard">
    <PageHeader title="Hardware Catalogue" description="Review imported specifications and link exact hardware records to business products." />
    <div className="table-panel">
      <div className="table-toolbar"><div className="toolbar-filters">
        <form role="search" className="toolbar-filters" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); setPage(1); setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim()) }}>
          <div className="search-box"><input name="search" aria-label="Search hardware catalogue" placeholder="Model or manufacturer" maxLength={120} /></div><Button type="submit">Search</Button>
        </form>
        <select className="filter-control" aria-label="Hardware category" value={category} onChange={event => { setCategory(event.target.value); setPage(1) }}><option value="">All categories</option>
          {categories.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}</select>
        <select className="filter-control" aria-label="Mapping status" value={mapping} onChange={event => { setMapping(event.target.value); setPage(1) }}><option value="">All mapping statuses</option><option value="mapped">Mapped</option><option value="unmapped">Unmapped</option></select>
      </div></div>
      {rows.isPending ? <p className="table-state" role="status">Loading catalogue…</p>
        : rows.isError ? <p className="table-state" role="alert">The hardware catalogue is unavailable. <Button onClick={() => void rows.refetch()}>Retry</Button></p>
          : rows.data.data.length ? <DataTable label="Hardware catalogue" rows={rows.data.data} columns={[
            { key: 'model', label: 'Model' }, { key: 'vendor', label: 'Manufacturer' }, { key: 'category', label: 'Category' },
            { key: 'mapped_count', label: 'Mapping' }, { key: 'version', label: 'Source version' },
          ]} renderCell={(row, column) => column.key === 'mapped_count'
            ? Number(row.mapped_count) ? `${row.mapped_count} linked` : 'Catalogue only'
            : String(row[column.key] ?? '')} rowActions={row => <Button size="small" onClick={() => setDetail(Number(row.id))}>Review</Button>} />
            : <p className="table-state">No hardware matches these filters.</p>}
      <div className="table-footnote">
        <span>{rows.data?.total ?? 0} records · Page {page} of {lastPage ?? page}</span>
        <TablePagination page={page} lastPage={lastPage} pageSize={pageSize} disabled={rows.isFetching || (lastPage != null && page > lastPage)} onPageChange={setPage}
          onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
      </div>
    </div>
    {detail != null && <Modal title="Review hardware record" size="wide" onClose={() => setDetail(undefined)}><HardwareRecord id={detail} canMap={Boolean(can('products.update'))} /></Modal>}
  </main>
}

function HardwareRecord({ id, canMap }: { id: number; canMap: boolean }) {
  const client = useQueryClient()
  const [category, setCategory] = useState('')
  const [selected, setSelected] = useState<ProductOption>()
  const detail = useQuery({ queryKey: ['hardware-catalogue-detail', id],
    queryFn: async () => (await apiClient.get<{ data: HardwareDetail }>(`${endpoint}/${id}`)).data.data,
  })
  const existing = useQuery({ queryKey: ['product-hardware-mapping', selected?.id], enabled: Boolean(canMap && selected),
    queryFn: async () => (await apiClient.get<{ data: { id: number; vendor: string; model: string } | null }>(`/api/v1/products/${selected?.id}/hardware-mapping`)).data.data,
  })
  const save = useMutation({
    mutationFn: async ({ product, next, previous }: { product: number; next: number | null; previous: number | null }) =>
      apiClient.put(`/api/v1/products/${product}/hardware-mapping`, { hardware_catalogue_id: next, previous_hardware_catalogue_id: previous }),
    onSuccess: async () => {
      setSelected(undefined)
      await Promise.all(['hardware-catalogue-detail', 'hardware-catalogue', 'product-hardware-mapping', 'pc-build-agent-offers', 'catalog'].map(key => client.invalidateQueries({ queryKey: [key] })))
    },
  })
  if (detail.isPending) return <p role="status">Loading hardware details…</p>
  if (detail.isError) return <p role="alert">Could not load hardware details.</p>
  const { part, source, products } = detail.data

  return <div className="action-form ai-form-controls">
    <h3>{part.name}</h3>
    <p>{part.generic ? 'GPU family reference. Verify the exact retail board before using these specifications.' : 'Imported hardware record. Missing fields require independent verification.'}</p>
    <p>{source.url.startsWith('https://') ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.name}</a> : source.name} · Version {source.version} · {source.license} · Acquired {source.acquired_on}</p>
    {part.evidence?.verified_at && <p>Source verification date {part.evidence.verified_at}</p>}
    {part.evidence?.reviewed?.url.startsWith('https://') && <p><a href={part.evidence.reviewed.url} target="_blank" rel="noopener noreferrer">Reviewed specification source</a> · {part.evidence.reviewed.reviewed_at} · {part.evidence.reviewed.fields.join(', ')}</p>}
    <details><summary>Source checksum and original record</summary><code className="ai-wrap">{source.sha256}</code><pre className="ai-wrap">{JSON.stringify(part.original, null, 2)}</pre></details>
    <details open><summary>Imported specifications</summary><dl className="ai-specs">{Object.entries(part.specs).map(([key, value]) =>
      <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{value == null ? 'Unknown' : typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>)}</dl></details>
    <h3>Linked business products</h3>
    {products.length ? <ul>{products.map(product => <li key={product.id}>{product.sku} · {product.name} ({product.status}){' '}
      {canMap && <Button size="small" disabled={save.isPending} onClick={() => save.mutate({ product: product.id, next: null, previous: id })}>Unlink {product.sku}</Button>}</li>)}</ul>
      : <p>Catalogue only. No business product is linked.</p>}
    {canMap && !part.generic && <div className="action-form">
      <h3>Link a business product</h3><p>Confirm the exact retail identity before linking. Prices and inventory quantities come from the business product.</p>
      <div className="order-form-grid"><CategoryProductPicker categoryId={category} productId={selected ? String(selected.id) : ''} selected={selected}
        eligible={product => product.tracking_type !== 'none'} disabled={save.isPending}
        onCategoryChange={value => { setCategory(value); setSelected(undefined) }} onProductChange={setSelected} /></div>
      {existing.isError && <p role="alert">Could not verify the current mapping. <Button onClick={() => void existing.refetch()}>Retry</Button></p>}
      {existing.data && <p>Current mapping: {existing.data.vendor} {existing.data.model}</p>}
      <div><Button variant="primary" disabled={!selected || !existing.isSuccess || save.isPending || existing.data?.id === id}
        onClick={() => selected && save.mutate({ product: selected.id, next: id, previous: existing.data?.id ?? null })}>
        {existing.data ? 'Replace mapping' : 'Link product'}</Button></div>
    </div>}
    {save.isError && <p className="alert alert-error" role="alert">{getFormError(save.error)}</p>}
    {save.isSuccess && <p role="status">Mapping updated.</p>}
  </div>
}
