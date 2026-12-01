import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/Button'
import { Field } from '../../components/ui/Field'
import { apiClient } from '../../services/api-client'
import { useAiAssist } from '../assistant/AiAssistProvider'
import { useInModal } from '../../components/ui/Modal'

interface Page<T> { data: T[]; next_cursor?: string | null }
interface Category { id: number; name: string; parent_id?: number | null; status?: string }
export interface ProductOption { id: number; name: string; sku: string; category_id?: number | null; status: string; tracking_type: string; selling_price: string; cost_price?: string }

function categoryLabel(category: Category, categories: Map<number, Category>): string {
  const names = [category.name]
  const visited = new Set([category.id])
  let parent = categories.get(Number(category.parent_id))
  while (parent && !visited.has(parent.id)) {
    names.unshift(parent.name); visited.add(parent.id)
    parent = categories.get(Number(parent.parent_id))
  }
  return names.join(' / ')
}

export function useProductSearch(search: string, categoryId = '', enabled = true) {
  return useInfiniteQuery({
    queryKey: ['catalog', 'products', 'by-category', categoryId, search],
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => (await apiClient.get<Page<ProductOption>>('/api/v1/products', { signal, params: { per_page: 100, category_id: categoryId || undefined, status: 'active', search: search || undefined, cursor: pageParam || undefined } })).data,
    getNextPageParam: last => last.next_cursor ?? undefined,
  })
}

const acceptAnyProduct = () => true

export function CategoryProductPicker({ categoryId, productId, selected, onCategoryChange, onProductChange, disabled = false, eligible = acceptAnyProduct, hardwareCategory }: {
  categoryId: string
  productId: string
  selected?: ProductOption
  eligible?: (product: ProductOption) => boolean
  hardwareCategory?: string
  onCategoryChange: (value: string) => void
  onProductChange: (product: ProductOption | undefined) => void
  disabled?: boolean
}) {
  const categories = useQuery({
    queryKey: ['catalog', 'product-categories'],
    queryFn: async () => {
      const rows: Category[] = []
      let cursor: string | null = null
      do {
        const response: Page<Category> = (await apiClient.get<Page<Category>>('/api/v1/categories', { params: { per_page: 100, cursor: cursor || undefined } })).data
        rows.push(...response.data); cursor = response.next_cursor ?? null
      } while (cursor)
      return rows
    },
  })
  const assistant = useAiAssist()
  const overlay = useInModal()
  const [search, setSearch] = useState('')
  const detail = useQuery({
    queryKey: ['catalog', 'picker-product', productId],
    enabled: Boolean(productId && !selected),
    queryFn: async () => (await apiClient.get<{ data: ProductOption }>(`/api/v1/products/${productId}`)).data.data,
  })
  const products = useProductSearch(search, categoryId)
  const categoryMap = new Map((categories.data ?? []).map(category => [category.id, category]))
  const current = selected ?? detail.data
  const choices = (products.data?.pages.flatMap(page => page.data) ?? []).filter(product => product.status === 'active' && eligible(product))
  const options = [...new Map([...(current ? [current] : []), ...choices].map(product => [product.id, product])).values()]
  useEffect(() => {
    const scanned = choices.find(product => product.sku.toLocaleLowerCase() === search.trim().toLocaleLowerCase())
    if (scanned && String(scanned.id) !== productId) onProductChange(scanned)
  }, [choices, search, productId, onProductChange])

  return <>
    <Field label="Category"><select value={categoryId} onChange={event => { setSearch(''); onCategoryChange(event.target.value) }} disabled={disabled || categories.isLoading || categories.isError}>
      <option value="">All categories</option>
      {(categories.data ?? []).filter(category => category.status !== 'inactive').map(category => <option key={category.id} value={category.id}>{categoryLabel(category, categoryMap)}</option>)}
    </select></Field>
    <div className="product-picker">
      <Field label="Search or scan SKU / barcode"><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Scan barcode or search products" disabled={disabled} /></Field>
      <Field label="Product" required><select value={productId} onChange={event => onProductChange(options.find(product => String(product.id) === event.target.value))} required disabled={disabled || products.isLoading || products.isError}>
        {productId && !options.some(option => String(option.id) === productId) && <option value={productId}>Product #{productId} (current)</option>}
        <option value="">{products.isLoading ? 'Loading products…' : options.length ? 'Select product' : 'No active products in this category'}</option>
        {options.map(product => <option key={product.id} value={product.id}>{product.sku} — {product.name} ({new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' }).format(Number(product.selling_price))})</option>)}
      </select></Field>
      {assistant?.allowed.includes('search') && <Button size="small" disabled={disabled} onClick={() => assistant.show('search', {
        label: current ? 'Product selection · ' + current.name : 'Product selection',
        filters: { status: 'active', category: hardwareCategory, business_category_id: categoryId ? Number(categoryId) : undefined },
        overlay, selectLabel: 'Select for this line', selectProduct: async id => {
          const product = (await apiClient.get<{ data: ProductOption }>(`/api/v1/products/${id}`)).data.data
          if (product.status !== 'active' || (categoryId && String(product.category_id) !== categoryId) || !eligible(product)) throw new Error('Product is unavailable.')
          setSearch('')
          onProductChange(product)
        },
      })}>Search by description</Button>}
      {(categories.isError || products.isError) && <div className="picker-feedback" role="alert">{products.isError ? 'Could not load products.' : 'Could not load categories; all products remain available.'}<Button size="small" onClick={() => { if (categories.isError) void categories.refetch(); if (products.isError) void products.refetch() }}>Retry</Button></div>}
      {products.hasNextPage && <Button size="small" variant="ghost" onClick={() => void products.fetchNextPage()} disabled={disabled || products.isFetchingNextPage}>{products.isFetchingNextPage ? 'Loading…' : 'Load more products'}</Button>}
    </div>
  </>
}
