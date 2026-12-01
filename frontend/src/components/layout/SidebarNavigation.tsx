import { ChevronDown, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { navigation, navigationGroups, type NavigationItem } from './navigation-config'

interface SidebarNavigationProps {
  visible: (item: NavigationItem) => boolean
  onReveal: () => void
  onSelect: () => void
}

const initiallyExpanded = new Set(['Sales', 'Inventories'])
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '\u2318K' : 'Ctrl+K'

export function SidebarNavigation({ visible, onReveal, onSelect }: SidebarNavigationProps) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const term = query.trim().toLocaleLowerCase()
  const matches = term ? navigation.filter(item => visible(item) && item.label.toLocaleLowerCase().includes(term)) : []

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      if (document.querySelector('dialog:modal')) return
      event.preventDefault()
      onReveal()
      requestAnimationFrame(() => input.current?.focus())
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [onReveal])

  function select() {
    setQuery('')
    onSelect()
  }

  function link({ label, icon: Icon, to }: NavigationItem, className = 'nav-link') {
    return <NavLink className={className} to={to} title={label} aria-label={label} onClick={select}>
      <Icon aria-hidden="true" /><span className="nav-label">{label}</span>
    </NavLink>
  }

  return <nav aria-label="Main navigation">
    <form className="nav-quick-search" role="search" aria-label="Find a page" onSubmit={event => {
      event.preventDefault()
      if (matches[0]) { navigate(matches[0].to); select() }
    }}>
      <Search size={15} aria-hidden="true" />
      <input ref={input} type="search" aria-label="Quick search" placeholder="Quick search..." value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setQuery('') } }} />
      {!query && <kbd aria-hidden="true">{shortcut}</kbd>}
    </form>
    <button className="icon-button nav-search-icon" type="button" aria-label="Quick search" title="Quick search"
      onClick={() => { onReveal(); requestAnimationFrame(() => input.current?.focus()) }}><Search aria-hidden="true" /></button>
    {term && <div className="nav-search-results">
      {matches.length ? <ul>{matches.map(item => <li key={item.to}>{link(item)}</li>)}</ul>
        : <p role="status">No matching pages.</p>}
    </div>}
    <div hidden={Boolean(term)}>
      {navigationGroups.map(group => {
        const items = group.items.filter(visible)
        if (!items.length) return null
        const GroupIcon = group.items[0].icon
        return <details className="nav-group" key={group.label} open={initiallyExpanded.has(group.label)}>
          <summary className="nav-group-toggle" title={group.label} aria-label={group.label}>
            <GroupIcon className="nav-group-icon" aria-hidden="true" />
            <span className="nav-group-label">{group.label}</span>
            <ChevronDown className="nav-group-chevron" aria-hidden="true" />
          </summary>
          <ul className="nav-group-items">{items.map(item => <li key={item.to}>{link(item)}</li>)}</ul>
        </details>
      })}
    </div>
  </nav>
}
