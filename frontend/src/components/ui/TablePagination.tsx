import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from './Button'

function visiblePages(page: number, lastPage: number) {
  if (lastPage <= 7) return Array.from({ length: lastPage }, (_, index) => index + 1)

  const start = page <= 4 ? 2 : Math.min(page - 1, lastPage - 4)
  const end = page >= lastPage - 3 ? lastPage - 1 : Math.max(page + 1, 5)
  return [
    1,
    ...(start > 2 ? ['start-gap'] : []),
    ...Array.from({ length: end - start + 1 }, (_, index) => index + start),
    ...(end < lastPage - 1 ? ['end-gap'] : []),
    lastPage,
  ]
}

const pageSizes = [25, 50, 100]

export function TablePagination({ page, lastPage = 1, pageSize, disabled = false, onPageChange, onPageSizeChange }: {
  page: number
  lastPage?: number
  pageSize: number
  disabled?: boolean
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
}) {
  return <nav className="table-pagination" aria-label="Table pagination">
    <label className="table-pagination-size">Rows per page
      <select value={pageSize} onChange={event => onPageSizeChange(Number(event.target.value))}>
        {pageSizes.map(size => <option key={size} value={size}>{size}</option>)}
      </select>
    </label>
    {lastPage > 1 && <>
      <div className="table-pagination-pages">
        <Button size="small" aria-label="Previous" title="Previous page" disabled={disabled || page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        {visiblePages(page, lastPage).map(number => typeof number === 'number'
          ? <Button key={number} size="small" variant={number === page ? 'primary' : 'secondary'} aria-label={`Page ${number}`}
              aria-current={number === page ? 'page' : undefined} disabled={disabled}
              onClick={() => { if (number !== page) onPageChange(number) }}>{number}</Button>
          : <span key={number} aria-hidden="true">...</span>)}
        <Button size="small" aria-label="Next" title="Next page" disabled={disabled || page >= lastPage} onClick={() => onPageChange(page + 1)}>
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
      <form key={page} className="table-pagination-jump" onSubmit={event => {
        event.preventDefault()
        const target = Number(new FormData(event.currentTarget).get('page'))
        if (!disabled && Number.isInteger(target) && target >= 1 && target <= lastPage && target !== page) onPageChange(target)
      }}>
        <label>Go to page <input name="page" type="number" inputMode="numeric" min={1} max={lastPage} step={1} defaultValue={page} required disabled={disabled} /></label>
        <Button size="small" type="submit" disabled={disabled}>Go</Button>
      </form>
    </>}
  </nav>
}
