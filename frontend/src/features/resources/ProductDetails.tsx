import { useQuery } from '@tanstack/react-query'
import { Button } from '../../components/ui/Button'
import { apiClient } from '../../services/api-client'
import { useAiAssist } from '../assistant/AiAssistProvider'

interface Product {
  name: string; sku: string; selling_price: string; description?: string | null; status: string
}

export function ProductDetails({ id }: { id: number }) {
  const assistant = useAiAssist()
  const detail = useQuery({ queryKey: ['detail', 'products', id],
    queryFn: async () => (await apiClient.get<{ data: Product }>(`/api/v1/products/${id}`)).data.data,
  })
  if (detail.isPending) return <p role="status">Loading product details…</p>
  if (detail.isError) return <p role="alert">Could not load product details.</p>
  const product = detail.data
  return <div className="action-form">
    <h3>{product.name}</h3>
    <p>{product.sku} · RM {product.selling_price} · {product.status}</p>
    {product.description && <p>{product.description}</p>}
    {assistant?.allowed.includes('technical') && <div><Button onClick={() =>
      assistant.show('technical', { label: product.name, record: { type: 'product', id }, overlay: true })}>Ask about this product</Button></div>}
  </div>
}
