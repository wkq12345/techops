import { ArrowLeftRight, Award, Layers, LayoutDashboard, MapPin, Package, ScanBarcode, Server, Settings, ShoppingBag, Tag, type LucideIcon } from 'lucide-react'
import { resourceByPath } from '../../features/resources/resource-config'

export interface NavigationItem { label: string; icon: LucideIcon; to: string; permission?: string }

function moduleLink(path: string, permission: string, icon?: LucideIcon, label?: string): NavigationItem {
  const resource = resourceByPath[path]
  return { label: label ?? resource.title, icon: icon ?? resource.icon, to: `/modules/${path}`, permission }
}

export const dashboardLink: NavigationItem = { label: 'Dashboard', icon: LayoutDashboard, to: '/dashboard' }

export const navigationGroups: Array<{ label: string; items: NavigationItem[] }> = [
  { label: 'Sales', items: [
    moduleLink('sales-orders', 'sales.create', ShoppingBag),
    moduleLink('invoices', 'products.view'),
    moduleLink('warranties', 'products.view'),
    moduleLink('returns', 'sales.create'),
    moduleLink('customers', 'products.view'),
  ] },
  { label: 'Inventories', items: [
    moduleLink('inventory', 'inventory.view', Package),
    moduleLink('products', 'products.view', Tag),
    ...(import.meta.env.VITE_HARDWARE_SEARCH === 'true' ? [{ label: 'Hardware Catalogue', icon: Server, to: '/hardware-catalogue', permission: 'products.view' }] : []),
    moduleLink('serialized-units', 'products.view', ScanBarcode),
    moduleLink('stock-movements', 'products.view', ArrowLeftRight),
    moduleLink('brands', 'products.view', Award),
    moduleLink('categories', 'products.view', Layers),
    moduleLink('warehouses', 'products.view'),
    moduleLink('warehouse-bins', 'products.view', MapPin),
  ] },
  { label: 'Purchasing', items: [
    moduleLink('purchase-orders', 'purchases.create'),
    moduleLink('goods-receipts', 'products.view'),
    moduleLink('suppliers', 'products.view'),
  ] },
  { label: 'Services', items: [
    moduleLink('repairs', 'repairs.view'),
    moduleLink('pc-builds', 'sales.create', undefined, 'PC Builder'),
  ] },
  { label: 'Administration', items: [
    moduleLink('reports', 'reports.view'),
    moduleLink('users', 'users.manage'),
    ...(import.meta.env.VITE_TECHNICAL_ASSISTANT === 'true' ? [{ label: 'AI configuration', icon: Settings, to: '/ai-configuration', permission: 'users.manage' }] : []),
    moduleLink('audit-logs', 'users.manage'),
  ] },
]

export const navigation = [dashboardLink, ...navigationGroups.flatMap(group => group.items)]

export function navigationSection(pathname: string) {
  return navigationGroups.find(group => group.items.some(item => item.to === pathname))?.label
}
