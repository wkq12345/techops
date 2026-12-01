import { Sparkles } from 'lucide-react'
import { Button } from '../../components/ui/Button'
import { useAiAssist } from './AiAssistProvider'

export function AiAssistButton() {
  const assistant = useAiAssist()
  if (!assistant?.allowed.length) return null
  return <Button id="ai-assist-toggle" className="ai-assist-toggle" size="small"
    variant={assistant.open ? 'primary' : 'ghost'} aria-label="AI Assist"
    aria-expanded={assistant.open} aria-controls="global-ai-assist"
    onClick={() => assistant.open ? assistant.close() : assistant.show()}>
    <Sparkles aria-hidden="true" /><span>AI Assist</span>
  </Button>
}
