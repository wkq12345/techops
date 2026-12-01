import { useEffect } from 'react'
import { Navigate } from 'react-router-dom'
import { DashboardPage } from '../dashboard/DashboardPage'
import { useAiAssist } from './AiAssistProvider'

export function AssistantEntry() {
  const assistant = useAiAssist()
  const show = assistant?.show
  const allowed = assistant?.allowed.includes('technical')
  useEffect(() => { if (allowed) show?.('technical') }, [allowed, show])
  return allowed ? <DashboardPage /> : <Navigate to="/dashboard" replace />
}
