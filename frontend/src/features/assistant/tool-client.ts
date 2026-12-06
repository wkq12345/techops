import { apiClient } from '../../services/api-client'

export const toolLabels = {
  search_products: 'Product search', get_product_details: 'Product details',
  check_stock: 'Current inventory', get_prices: 'Current prices',
  validate_compatibility: 'Compatibility check', generate_pc_build: 'Build preview',
  find_alternatives: 'Replacement search', retrieve_knowledge: 'Technical documentation',
  compare_products: 'Hardware comparison', prepare_sales_draft: 'Sales draft revalidation',
} as const
export type ToolName = keyof typeof toolLabels
export interface ToolEvent { tool: ToolName; status: number; duration_ms: number; executed: boolean }
interface ToolResult<T> extends ToolEvent { data: T | null }
interface Call { tool: ToolName; arguments: object }

export async function runTools<T>(calls: Call[], signal?: AbortSignal) {
  const response = await apiClient.post<{ data: ToolResult<T>[] }>('/api/v1/ai-tools/execute', { calls }, {
    signal, timeout: calls.some(call => call.tool === 'retrieve_knowledge') ? 140_000 : 30_000,
    validateStatus: status => status >= 200 && status < 600,
  })
  if (!Array.isArray(response.data?.data) || response.data.data.length !== calls.length || response.data.data.some((item, index) =>
    item?.tool !== calls[index].tool || !Number.isInteger(item.status) || typeof item.executed !== 'boolean' || !Number.isFinite(item.duration_ms),
  )) throw new Error('Tool request unavailable')
  return response.data.data
}

export function toolData<T>(result: ToolResult<T>): T {
  if (result.status !== 200 || result.data === null) throw new Error('Tool request failed')
  return result.data
}

export async function runTool<T>(tool: ToolName, args: object): Promise<T> {
  return toolData((await runTools<T>([{ tool, arguments: args }]))[0])
}
