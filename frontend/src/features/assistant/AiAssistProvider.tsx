import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useCurrentUser } from '../auth/use-current-user'
import { categories, defaultCategory, type Category, type Context } from './assistant-categories'
import { AiAssistDrawer } from './AiAssistDrawer'

interface AssistantAccess {
  can: (permission: string) => boolean
  open: boolean
  allowed: Category[]
  show: (category?: Category, context?: Context) => void
  close: () => void
}

const AssistantContext = createContext<AssistantAccess | null>(null)
export const useAiAssist = () => useContext(AssistantContext)

export function AiAssistProvider({ children }: { children: ReactNode }) {
  const { data: user } = useCurrentUser()
  return <AssistantSession key={user?.id ?? 'signed-out'}>{children}</AssistantSession>
}

function AssistantSession({ children }: { children: ReactNode }) {
  const { data: user } = useCurrentUser()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<{ path: string; category: Category; context?: Context }>()
  const can = useCallback((permission: string) => Boolean(user?.permissions?.includes(permission)
    || user?.roles?.some(role => role === 'admin' || role === 'super-admin')), [user])
  const allowed = useMemo(() => {
    if (!can('products.view')) return []
    const search = import.meta.env.VITE_HARDWARE_SEARCH === 'true'
    const technical = import.meta.env.VITE_TECHNICAL_ASSISTANT === 'true'
    const sales = can('sales.create')
    const build = sales && can('inventory.view') && import.meta.env.VITE_PC_BUILD_AGENT === 'true'
    const compatibility = sales && import.meta.env.VITE_HARDWARE_COMPATIBILITY === 'true'
    return categories.map(item => item.id).filter(category => ({
      search, technical, build, compatibility, sales: sales && (search || build),
      repair: can('repairs.view') && (technical || search || compatibility),
    })[category])
  }, [can])
  const show = useCallback((category?: Category, context?: Context) => {
    if (!allowed.length || (category && !allowed.includes(category))) return
    if (context?.record?.type === 'repair' && !can('repairs.view')) return
    if (category) setSelection({ path: pathname, category, context })
    setOpen(true)
  }, [allowed, can, pathname])
  const close = useCallback(() => {
    setOpen(false)
    setSelection(previous => previous?.context?.overlay ? { path: previous.path, category: previous.category } : previous)
  }, [])
  useEffect(() => {
    setSelection(previous => previous?.path === pathname ? previous : undefined)
  }, [pathname])
  const selected = selection?.path === pathname && allowed.includes(selection.category) ? selection : undefined
  const preferred = defaultCategory(pathname)
  const category = selected?.category ?? (allowed.includes(preferred) ? preferred : allowed[0])
  const access = { can, open: open && Boolean(category), allowed, show, close }

  return <AssistantContext value={access}>
    {children}
    {category && <AiAssistDrawer open={access.open} category={category} context={selected?.context}
      choose={next => setSelection({ path: pathname, category: next, context: selected?.context })}
      path={pathname} />}
  </AssistantContext>
}
