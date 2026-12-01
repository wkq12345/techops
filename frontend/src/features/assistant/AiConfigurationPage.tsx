import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { PageHeader } from '../../components/ui/PageHeader'
import { apiClient } from '../../services/api-client'
import { useCurrentUser } from '../auth/use-current-user'

interface AiStatus {
  status: 'available' | 'busy' | 'cooldown' | 'unavailable' | 'disabled'
  provider?: string
  model?: string
  gpu_layers?: number | null
  concurrency?: number
}
const stateLabels: Record<AiStatus['status'], string> = {
  available: 'Local runtime reachable', busy: 'Inference in progress', cooldown: 'Provider cooling down after failures',
  unavailable: 'Local inference unavailable', disabled: 'Local inference disabled',
}

export function AiConfigurationPage() {
  const user = useCurrentUser()
  const allowed = Boolean(user.data?.roles.some(role => ['admin', 'super-admin'].includes(role)))
  const query = useQuery({ queryKey: ['ai-status'], enabled: allowed, retry: false,
    queryFn: async () => (await apiClient.get<{ data: AiStatus }>('/api/v1/ai-status')).data.data,
  })
  if (user.isLoading) return <p role="status">Loading access…</p>
  if (!allowed) return <Navigate to="/dashboard" replace />
  const status = query.data

  return <main className="dashboard">
    <PageHeader title="AI configuration" description="Review local runtime status and fallback behavior." actions={<Button disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh status</Button>} />
    <section className="panel action-form">
      <h3>Local inference</h3>
      <p role="status">{status ? stateLabels[status.status] : query.isError ? 'Could not load inference status' : 'Checking runtime…'}</p>
      {status?.model && <dl className="ai-specs">
        <div><dt>Model</dt><dd>{status.model}</dd></div>
        <div><dt>Placement</dt><dd>{status.gpu_layers === 0 ? 'CPU only' : status.gpu_layers == null ? 'Automatic' : `${status.gpu_layers} GPU layers configured`}</dd></div>
        <div><dt>Concurrent requests</dt><dd>{status.concurrency}</dd></div>
      </dl>}
      <p>The Technical Assistant can return sources during an inference outage. PC Builder accepts manually entered requirements.</p>
      <p>Runtime settings are managed on the isolated host. GPU inference remains paused pending approval.</p>
    </section>
  </main>
}
