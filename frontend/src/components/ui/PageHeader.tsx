import type { ReactNode } from 'react'

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return <header className="workspace-heading">
    <div className="workspace-heading-row"><div><h1>{title}</h1><p>{description}</p></div>{actions && <div className="resource-actions">{actions}</div>}</div>
  </header>
}
