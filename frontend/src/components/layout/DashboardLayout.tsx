import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Cpu, LogOut, Menu, UserRound, X } from 'lucide-react'
import { useCallback, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '../ui/Button'
import { DropdownMenu } from '../ui/DropdownMenu'
import { AiAssistButton } from '../../features/assistant/AiAssistButton'
import { AiAssistProvider } from '../../features/assistant/AiAssistProvider'
import { ThemeToggle } from '../theme/ThemeToggle'
import { logout } from '../../features/auth/auth-api'
import { useCurrentUser } from '../../features/auth/use-current-user'
import { clearSessionCache } from '../../features/auth/session-cache'
import { getFormError } from '../../features/auth/form-error'
import { navigation, navigationSection } from './navigation-config'
import { SidebarNavigation } from './SidebarNavigation'

export function DashboardLayout() {
  return <AiAssistProvider><DashboardShell /></AiAssistProvider>
}

function DashboardShell() {
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('techops-nav-collapsed') === 'true')
  const location = useLocation()
  const { pathname } = location
  const pageName = pathname === '/account' ? 'My account'
    : pathname === '/technical-assistant' ? 'Technical Assistant'
      : navigation.find(item => item.to === pathname)?.label ?? 'Workspace'
  const section = navigationSection(pathname)
  const { data: user } = useCurrentUser()
  const visible = (item: typeof navigation[number]) => !item.permission || Boolean(user?.roles.some(role => ['admin', 'super-admin'].includes(role)) || user?.permissions.includes(item.permission))
  const revealNavigation = useCallback(() => {
    if (window.matchMedia('(max-width: 780px)').matches) setOpen(true)
    else setCollapsed(false)
  }, [])
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const logoutMutation = useMutation({
    mutationFn: logout,
    onSuccess: async () => {
      await clearSessionCache(queryClient)
      navigate('/login', { replace: true })
    },
  })

  return (
    <div className={`app-shell${collapsed ? ' nav-collapsed' : ''}`}>
      <aside id="main-navigation" className={open ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-brand">
          <Link className="sidebar-home" to="/dashboard" aria-label="TechOps dashboard" title="Dashboard" onClick={() => setOpen(false)}>
            <span className="brand-mark"><Cpu aria-hidden="true" /></span><span className="brand-name">TechOps</span>
          </Link>
          <button className="icon-button mobile-only" aria-label="Close navigation" onClick={() => setOpen(false)}><X /></button>
        </div>
        <SidebarNavigation visible={visible} onReveal={revealNavigation} onSelect={() => setOpen(false)} />
      </aside>
      {open && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setOpen(false)} />}
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-start"><Button className="desktop-only" variant="ghost" size="icon" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed} aria-controls="main-navigation" onClick={() => { setCollapsed(!collapsed); localStorage.setItem('techops-nav-collapsed', String(!collapsed)) }}><Menu /></Button><Button className="mobile-only" variant="ghost" size="icon" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open} aria-controls="main-navigation" onClick={() => setOpen(!open)}><Menu /></Button>
            <nav className="topbar-breadcrumbs" aria-label="Breadcrumb">
              <Link to="/dashboard">TechOps</Link>
              <span aria-hidden="true">/</span>
              {section && <><span className="topbar-section">{section}</span><span className="topbar-section" aria-hidden="true">/</span></>}
              <span className="topbar-page" aria-current="page" title={pageName}>{pageName}</span>
            </nav>
          </div>
          <div className="topbar-end">
            <div className="topbar-tools" role="group" aria-label="Workspace controls">
              <ThemeToggle />
              <AiAssistButton />
            </div>
            <DropdownMenu label="Account menu" trigger={<UserRound aria-hidden="true" />} heading={<><strong>{user?.name}</strong><small>{user?.email}</small></>} items={[
              { label: 'My account', icon: UserRound, to: '/account' },
              { label: logoutMutation.isPending ? 'Signing out…' : 'Sign out', icon: LogOut, variant: 'danger', disabled: logoutMutation.isPending, onSelect: () => logoutMutation.mutate() },
            ]} />
          </div>
        </header>
        {logoutMutation.isError && <div className="alert alert-error session-alert" role="alert">Sign out failed: {getFormError(logoutMutation.error)} <Button size="small" onClick={() => logoutMutation.mutate()}>Retry sign out</Button></div>}
        <Outlet />
      </div>
    </div>
  )
}
