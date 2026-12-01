export const categories = [
  { id: 'build', label: 'PC Builder', prompts: ['Build a gaming PC under RM5000 with 32GB RAM and 1TB SSD.', 'Plan an in-stock workstation under RM4500.'] },
  { id: 'search', label: 'Product Search', prompts: ['Find a GPU with at least 8GB VRAM.', 'Show 1TB NVMe SSDs under RM300.', 'Find an in-stock AMD processor for gaming.'] },
  { id: 'compatibility', label: 'Compatibility Check', prompts: ['Check selected hardware', 'Check a proposed replacement'] },
  { id: 'technical', label: 'Technical Assistant', prompts: ['What socket does the Ryzen 5 9600X use?', 'What power supply does the RTX 5080 require?'] },
  { id: 'sales', label: 'Sales Help', prompts: ['Recommend an in-stock AMD processor for gaming.', 'Build a gaming PC under RM5000 with 32GB RAM.'] },
  { id: 'repair', label: 'Repair Help', prompts: ['Find manufacturer troubleshooting guidance.', 'Find a replacement DDR5 memory kit.', 'Check replacement compatibility'] },
] as const

export type Category = typeof categories[number]['id']
export type Task = 'search' | 'build' | 'compatibility' | 'technical'
export interface ComponentSelection { product_id: number; category: string; quantity: number }
export interface Context {
  label: string
  record?: { type: 'product' | 'repair'; id: number }
  components?: ComponentSelection[]
  filters?: { category?: string; business_category_id?: number; status?: string; product_type?: string }
  selectProduct?: (id: number) => Promise<void>
  selectLabel?: string
  overlay?: boolean
}

export function defaultCategory(path: string): Category {
  if (/\/(products|inventory|hardware-catalogue|purchase-orders)$/.test(path)) return 'search'
  if (path.endsWith('/sales-orders')) return 'sales'
  if (path.endsWith('/pc-builds')) return 'build'
  if (path.endsWith('/repairs')) return 'repair'
  return 'technical'
}

export function tasksFor(category: Category): readonly Task[] {
  if (category === 'sales') return ['search', 'build']
  if (category === 'repair') return ['technical', 'search', 'compatibility']
  return [category]
}

export const taskLabels: Record<Task, string> = {
  search: 'Find products', build: 'Plan a build', compatibility: 'Select and validate parts', technical: 'Ask for guidance',
}
