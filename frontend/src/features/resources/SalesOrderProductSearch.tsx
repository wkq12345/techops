import { ScanBarcode } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '../../components/ui/Button'
import { useInModal } from '../../components/ui/Modal'
import { useAiAssist } from '../assistant/AiAssistProvider'
import { apiClient } from '../../services/api-client'
import { useProductSearch, type ProductOption } from './CategoryProductPicker'

export function SalesOrderProductSearch({ disabled, onAdd }: {
  disabled: boolean; onAdd: (product: ProductOption) => void
}) {
  const [query, setQuery] = useState('')
  const [browse, setBrowse] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const lookup = useRef(false)
  const assistant = useAiAssist()
  const overlay = useInModal()
  const term = query.trim()
  const products = useProductSearch(term, '', Boolean(term || browse))
  const results = products.data?.pages.flatMap(page => page.data).filter(item => item.status === 'active') ?? []

  function add(product: ProductOption) {
    onAdd(product)
    setQuery('')
    setBrowse(false)
    input.current?.focus()
  }

  async function addScannedProduct() {
    if (!term || lookup.current || disabled) return
    lookup.current = true
    try {
      const response = products.isFetching ? await products.refetch({ cancelRefetch: false }) : products
      if (input.current?.value.trim() !== term) return
      const matches = response.data?.pages.flatMap(page => page.data).filter(item => item.status === 'active') ?? []
      const exact = matches.find(item => item.sku.toLowerCase() === term.toLowerCase())
      if (exact) add(exact)
    } finally { lookup.current = false }
  }

  return <div className="sales-product-search">
    <div className="sales-product-search-bar">
      <ScanBarcode aria-hidden="true" />
      <input ref={input} type="search" aria-label="Search or scan SKU / barcode" placeholder="Scan barcode or search by SKU or product name"
        value={query} disabled={disabled} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void addScannedProduct() }
        }} />
      <Button size="small" disabled={disabled} aria-pressed={browse} onClick={() => { setBrowse(!browse); input.current?.focus() }}>Browse</Button>
      {assistant?.allowed.includes('search') && <Button size="small" disabled={disabled} onClick={() => assistant.show('search', {
        label: 'Sales order products', filters: { status: 'active' }, overlay, selectLabel: 'Add to order',
        selectProduct: async id => {
          const product = (await apiClient.get<{ data: ProductOption }>('/api/v1/products/' + id)).data.data
          if (product.status !== 'active') throw new Error('Product is unavailable.')
          add(product)
        },
      })}>Search by description</Button>}
    </div>
    {(term || browse) && <div className="sales-product-search-results">
      {products.isError ? <p role="alert">Could not load products. <Button size="small" onClick={() => void products.refetch()}>Retry</Button></p>
        : products.isPending ? <p role="status">Loading products...</p>
        : results.length ? <ul>{results.map(item => <li key={item.id}>
          <Button variant="ghost" disabled={disabled} onClick={() => add(item)}>{item.name} <span className="sku-cell">{item.sku}</span></Button>
        </li>)}</ul> : <p role="status">No matching products.</p>}
      {products.hasNextPage && <Button size="small" disabled={disabled || products.isFetchingNextPage} onClick={() => void products.fetchNextPage()}>Load more products</Button>}
    </div>}
  </div>
}
