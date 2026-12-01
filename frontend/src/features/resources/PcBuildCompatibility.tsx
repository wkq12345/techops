import { useMutation } from '@tanstack/react-query'
import { Button } from '../../components/ui/Button'
import { apiClient } from '../../services/api-client'
import { getFormError } from '../auth/form-error'
import { CompatibilityFindings } from './HardwareCompatibility'

type Compatibility = { status: string; verified?: boolean; results: Parameters<typeof CompatibilityFindings>[0]['results'] }

export function PcBuildCompatibility({ buildId, showSaveHint = false }: { buildId: number; showSaveHint?: boolean }) {
  const check = useMutation({ mutationFn: async () => (await apiClient.post<{ data: Compatibility }>(`/api/v1/pc-builds/${buildId}/validate`)).data.data })
  return <div className="action-form">
    <h3>Compatibility check</h3>
    {showSaveHint && <p>Checks saved components. Save your changes before checking again.</p>}
    <Button variant="primary" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Checking…' : 'Check compatibility'}</Button>
    {check.isError && <div className="alert alert-error" role="alert">{getFormError(check.error)}</div>}
    {check.data && <div className="compatibility-results"><strong className={`compatibility-status compatibility-status--${check.data.status}`}>Result: {check.data.status}</strong>{check.data.verified === false && <p>Full configuration verification is pending.</p>}<CompatibilityFindings results={check.data.results} /></div>}
  </div>
}
