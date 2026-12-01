import { Maximize2, Minimize2, Plus, Send, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { HardwareCompatibility } from '../resources/HardwareCompatibility'
import { HardwareResults, searchFilters, searchHardware, searchModes, type HardwareMatch, type SearchFilters, type SearchMode } from '../resources/HardwareSearch'
import { PcBuildAgent, extractBuildRequirements, type Intake } from '../resources/PcBuildAgent'
import { ask, AssistantAnswer, answerText, type Answer } from './AssistantAnswer'
import { categories, tasksFor, taskLabels, type Category, type Context, type Task } from './assistant-categories'
import { SearchControls, readSearchControls } from './SearchControls'
import { useAiAssist } from './AiAssistProvider'
import './ai-assist.css'

type SearchSelection = SearchMode | 'compare'
const compareEnabled = import.meta.env.DEV || import.meta.env.VITE_HARDWARE_SEARCH_COMPARE === 'true'

type Result = { type: 'technical'; answer: Answer } | { type: 'search'; groups: Array<{ mode: SearchMode; rows: HardwareMatch[] }>; filters: SearchFilters }
  | { type: 'build'; intake: Intake } | { type: 'compatibility' }

interface Turn {
  id: number
  category: Category
  task: Task
  text: string
  context?: Omit<Context, 'selectProduct' | 'overlay'>
  mode: SearchSelection
  searchOverrides?: SearchFilters
  result?: Result
  state: 'pending' | 'done' | 'error' | 'cancelled'
}

const widthRange = (width: number) => Math.min(650, Math.max(340, width))
const inputLimits: Record<Task, number> = { search: 300, technical: 600, build: 1200, compatibility: 300 }
const moduleLabels: Record<string, string> = {
  products: 'Products', inventory: 'Inventory', 'hardware-catalogue': 'Hardware Catalogue',
  'sales-orders': 'Sales Orders', 'purchase-orders': 'Purchase Orders', 'pc-builds': 'PC Builds', repairs: 'Repair Tickets',
}

function suggestedTask(category: Category, text: string, fallback: Task): Task {
  if (category === 'sales' && /\bbuild\b/i.test(text)) return 'build'
  if (category === 'repair' && /\bcompatibility\b/i.test(text)) return 'compatibility'
  if (category === 'repair' && /\b(?:find|search).*\breplacement\b/i.test(text)) return 'search'
  return fallback
}

function resultText(result: Result) {
  if (result.type === 'technical') return answerText(result.answer)
  if (result.type === 'search') return result.groups.flatMap(group => group.rows).map(row => [row.name, row.manufacturer, row.category, row.selling_price && 'RM ' + row.selling_price].filter(Boolean).join(' · ')).join('\n')
  if (result.type === 'build') return [...result.intake.questions, ...Object.entries(result.intake.requirements ?? {}).map(([key, value]) =>
    key.replaceAll('_', ' ') + ': ' + (typeof value === 'object' ? JSON.stringify(value) : String(value)))].join('\n')
  return ''
}

export function AiAssistDrawer({ open, category, context, choose, path }: {
  open: boolean; category: Category; context?: Context; choose: (category: Category) => void; path: string
}) {
  const assistant = useAiAssist()!
  const navigate = useNavigate()
  const [width, setWidth] = useState(420)
  const [categoryChosen, setCategoryChosen] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [taskSelection, setTaskSelection] = useState<{ category: Category; task: Task }>()
  const [mode, setMode] = useState<SearchSelection>('hybrid')
  const [clearPending, setClearPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [picking, setPicking] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const composer = useRef<HTMLFormElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const inFlight = useRef<AbortController | null>(null)
  const nextId = useRef(0)
  const mounted = useRef(true)
  const modal = Boolean(context?.overlay)
  const entry = categories.find(item => item.id === category)!
  const permittedTasks = tasksFor(category).filter(task => assistant.allowed.includes(task))
  const task = taskSelection?.category === category && permittedTasks.includes(taskSelection.task) ? taskSelection.task : permittedTasks[0]
  const pending = turns.some(turn => turn.state === 'pending')
  const module = path.split('/').at(-1) ?? ''
  const contextLabel = context?.label ?? moduleLabels[module]
  const productTarget = module === 'pc-builds' && assistant.can('sales.create') ? { module, label: 'Add to PC build draft' }
    : module === 'sales-orders' && assistant.can('sales.create') ? { module, label: 'Add to sales order draft' }
      : module === 'purchase-orders' && assistant.can('purchases.create') ? { module, label: 'Add to purchase order draft' } : undefined

  useLayoutEffect(() => {
    if (!open || !dialog.current) return
    const node = dialog.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // Native modal layering is needed only when a business dialog launches the assistant.
    if (modal) node.showModal()
    else node.show()
    ;(textarea.current ?? node.querySelector<HTMLElement>('.ai-assist-close'))?.focus()
    return () => {
      node.close()
      if (node.contains(document.activeElement) || document.activeElement === document.body) {
        if (previous?.isConnected) previous.focus()
        else document.getElementById('ai-assist-toggle')?.focus()
      }
    }
  }, [open, modal])

  useLayoutEffect(() => {
    if (!open) return
    document.body.style.setProperty('--assistant-active-width', width + 'px')
    return () => { document.body.style.removeProperty('--assistant-active-width') }
  }, [width, open])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; inFlight.current?.abort() }
  }, [])
  useEffect(() => {
    if (open && history.current) history.current.scrollTop = history.current.scrollHeight
  }, [open, turns.length, pending])

  function reset() {
    inFlight.current?.abort()
    inFlight.current = null
    setTurns([])
    setCategoryChosen(false)
    setInput('')
    setNotice('')
    setClearPending(false)
    textarea.current?.focus()
  }

  async function run(turn: Turn) {
    if (inFlight.current || !assistant.allowed.includes(turn.category) || !assistant.allowed.includes(turn.task)) return
    setNotice('')
    const controller = new AbortController()
    inFlight.current = controller
    setTurns(previous => previous.some(item => item.id === turn.id)
      ? previous.map(item => item.id === turn.id ? { ...turn, state: 'pending' } : item)
      : [...previous.slice(-19), turn])
    try {
      let result: Result
      if (turn.task === 'compatibility') result = { type: 'compatibility' }
      else if (turn.task === 'technical') {
        const record = turn.context?.record
        if (record?.type === 'repair' && !assistant.can('repairs.view')) throw new Error('Missing repair access')
        result = { type: 'technical', answer: await ask(turn.text, record, controller.signal) }
      } else if (turn.task === 'build') {
        result = { type: 'build', intake: await extractBuildRequirements(turn.text, controller.signal) }
      } else {
        const filters = { ...searchFilters(turn.text, turn.context?.filters), ...turn.searchOverrides, ...Object.fromEntries(
          Object.entries(turn.context?.filters ?? {}).filter(([, value]) => value != null),
        ) }
        if (filters.in_stock && !assistant.can('inventory.view')) throw new Error('Stock filtering requires inventory access')
        const modes = turn.mode === 'compare' ? searchModes : [turn.mode]
        const groups = await Promise.all(modes.map(async mode => ({
          mode, rows: await searchHardware(turn.text, filters, mode, controller.signal, turn.mode === 'compare' ? 5 : 8),
        })))
        result = { type: 'search', groups, filters }
      }
      if (!controller.signal.aborted) setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, result, state: 'done' } : item))
    } catch {
      if (!controller.signal.aborted) setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, state: 'error' } : item))
    } finally {
      if (inFlight.current === controller) inFlight.current = null
    }
  }

  function send(text: string, requestedTask = task, selectedContext = context) {
    if (requestedTask && taskSelection?.category !== category) {
      const inferred = suggestedTask(category, text, requestedTask)
      if (permittedTasks.includes(inferred)) requestedTask = inferred
    }
    if (inFlight.current || !requestedTask || text.trim().length < 3 || text.trim().length > inputLimits[requestedTask]) return
    const snapshot = selectedContext && {
      label: selectedContext.label, record: selectedContext.record, components: selectedContext.components, filters: selectedContext.filters,
    }
    if (requestedTask === 'search' && composer.current && !composer.current.reportValidity()) return
    const searchOverrides = requestedTask === 'search' && composer.current ? readSearchControls(composer.current) : undefined
    setInput('')
    void run({ id: ++nextId.current, category, task: requestedTask, text: text.trim(), context: snapshot, mode, searchOverrides, state: 'pending' })
  }

  function cancel() {
    inFlight.current?.abort()
    inFlight.current = null
    setTurns(previous => previous.map(turn => turn.state === 'pending' ? { ...turn, state: 'cancelled' } : turn))
  }

  async function select(row: HardwareMatch) {
    if (!row.linked_product_id || !row.is_active_offer || picking) return
    if (context?.selectProduct) {
      if (context.filters?.category && context.filters.category !== row.category) {
        setNotice('Choose a result in the component category for this line.')
        return
      }
      setPicking(true)
      try { await context.selectProduct(row.linked_product_id); assistant.close() }
      catch { if (mounted.current) setNotice('This product is unavailable in the current form. Choose another product.') }
      finally { if (mounted.current) setPicking(false) }
    } else if (productTarget) {
      assistant.close()
      navigate('/modules/' + productTarget.module, { state: { aiProduct: { id: row.linked_product_id, category: row.category } } })
    }
  }

  function response(turn: Turn) {
    if (!assistant.allowed.includes(turn.category) || !assistant.allowed.includes(turn.task)) return null
    if (turn.context?.record?.type === 'repair' && !assistant.can('repairs.view')) return null
    if (turn.state === 'pending') return <p role="status">Processing your request…</p>
    if (turn.state === 'cancelled') return <p role="status">Request cancelled in this workspace.</p>
    if (turn.state === 'error') return <p role="alert">Unable to complete this request. Check your access or try again.</p>
    const result = turn.result
    if (!result) return null
    if (result.type === 'technical') return <AssistantAnswer answer={result.answer} repair={turn.category === 'repair' || turn.context?.record?.type === 'repair'} />
    if (result.type === 'compatibility') return <HardwareCompatibility stockAllowed={assistant.can('inventory.view')}
      initial={turn.context?.components} onApply={modal ? undefined : components => {
        assistant.close()
        navigate('/modules/pc-builds', { state: { aiComponents: components } })
      }} />
    if (result.type === 'build') return <PcBuildAgent intake={result.intake}
      onSaleDraft={modal ? undefined : candidate => {
        assistant.close()
        navigate('/modules/sales-orders', { state: { buildSaleDraft: candidate } })
      }}
      onBuildDraft={modal ? undefined : build => {
        assistant.close()
        navigate('/modules/pc-builds', { state: { aiBuild: build } })
      }}
      onValidate={assistant.allowed.includes('compatibility') ? candidate => {
        void run({ id: ++nextId.current, category: 'compatibility', task: 'compatibility',
          text: 'Validate or replace components in the selected build', mode,
          context: { label: 'Generated build preview', components: candidate.items.map(item => ({
            product_id: item.product_id, category: item.category, quantity: item.quantity,
          })) }, state: 'pending' })
      } : undefined} />
    const filters = Object.entries(result.filters).map(([key, value]) => key === 'specs'
      ? (value as Array<{ field: string; minimum: number }>).map(spec => spec.field.replaceAll('_', ' ') + ' ≥ ' + spec.minimum).join(', ')
      : key.replaceAll('_', ' ') + ': ' + String(value))
    const compare = result.groups.length > 1
    return <>
      <p className="muted-text">{compare ? 'Search comparison' : result.groups[0].mode + ' search'}{filters.length > 0 && ' · ' + filters.join(' · ')}</p>
      {/\bwi[- ]?fi\b/i.test(turn.text) && <p className="muted-text">Wi-Fi is a ranking cue. Verify wireless support in the exact model specifications.</p>}
      {result.groups.map(group => <section key={group.mode} aria-label={group.mode + ' results'}>
        {compare && <h4>{group.mode}</h4>}
        <HardwareResults rows={group.rows} compare={compare} busy={picking} onOpen={modal ? undefined : row => {
        assistant.close()
        navigate('/modules/products?record=' + row.linked_product_id)
      }} onSelect={context?.selectProduct || (!modal && productTarget) ? select : undefined}
        selectLabel={context?.selectLabel ?? productTarget?.label} />
      </section>)}
    </>
  }

  function chooseCategory(next: Category) {
    choose(next)
    setCategoryChosen(true)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pending) send(input)
  }

  return createPortal(<dialog ref={dialog} id="global-ai-assist" className="ai-assist-drawer"
    aria-labelledby="ai-assist-heading" aria-modal={modal || undefined}
    style={{ '--assistant-width': width + 'px' } as CSSProperties}
    onCancel={event => { event.preventDefault(); assistant.close() }}
    onKeyDown={event => { if (event.key === 'Escape' && !modal) { event.stopPropagation(); assistant.close() } }}>
    <div className="ai-assist-resizer" role="separator" tabIndex={0} aria-label="Resize AI Assist" aria-orientation="vertical"
      aria-valuemin={340} aria-valuemax={650} aria-valuenow={width}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(widthRange(window.innerWidth - event.clientX))
      }}
      onKeyDown={event => {
        const delta = event.key === 'ArrowLeft' ? 20 : event.key === 'ArrowRight' ? -20 : 0
        if (delta) { event.preventDefault(); setWidth(previous => widthRange(previous + delta)) }
      }} />
    <header className="ai-assist-header">
      <span className="ai-assist-mark"><Sparkles size={17} aria-hidden="true" /></span>
      <h2 id="ai-assist-heading">AI Assist</h2>
      <div className="ai-assist-actions">
        <Button size="icon" variant="ghost" aria-label="New chat" title="New chat" onClick={() => turns.length ? setClearPending(true) : reset()}><Plus /></Button>
        <Button size="icon" variant="ghost" aria-label="Clear chat" title="Clear chat" disabled={!turns.length && !input} onClick={() => setClearPending(true)}><Trash2 /></Button>
        <Button className="ai-assist-expand" size="icon" variant="ghost" aria-label={width < 650 ? 'Expand assistant' : 'Reduce assistant'} title={width < 650 ? 'Expand assistant' : 'Reduce assistant'} onClick={() => setWidth(width < 650 ? 650 : 420)}>{width < 650 ? <Maximize2 /> : <Minimize2 />}</Button>
        <Button className="ai-assist-close" size="icon" variant="ghost" aria-label="Close assistant" title="Close assistant" onClick={assistant.close}><X /></Button>
      </div>
    </header>
    <div className="ai-assist-controls">
      <label className="ai-assist-select"><span>Category</span><select aria-label="Assistant category" value={category} onChange={event => chooseCategory(event.target.value as Category)}>
        {categories.filter(item => assistant.allowed.includes(item.id)).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {permittedTasks.length > 1 && <label className="ai-assist-select"><span>Task</span><select aria-label="Assistant task" value={task} onChange={event => setTaskSelection({ category, task: event.target.value as Task })}>
        {permittedTasks.map(value => <option key={value} value={value}>{taskLabels[value]}</option>)}
      </select></label>}
      {contextLabel && <span className="ai-assist-context" title={contextLabel}>Context · {contextLabel}</span>}
    </div>
    {clearPending && <div className="ai-assist-confirm" role="group" aria-label="Confirm clearing the chat">
      <p>Discard this conversation and its results?</p>
      <Button size="small" variant="danger" onClick={reset}>Clear conversation</Button>
      <Button size="small" onClick={() => setClearPending(false)}>Keep conversation</Button>
    </div>}
    <div className="ai-assist-scroll" ref={history}>
      {!turns.length && !categoryChosen && <div className="ai-assist-empty">
        <span className="ai-assist-mark"><Sparkles size={19} aria-hidden="true" /></span>
        <h3>What can I help with?</h3>
        <div className="ai-assist-actions">{categories.filter(item => assistant.allowed.includes(item.id)).map(item =>
          <Button key={item.id} size="small" variant={item.id === category ? 'primary' : 'secondary'} aria-pressed={item.id === category} onClick={() => chooseCategory(item.id)}>{item.label}</Button>)}</div>
      </div>}
      <div role="log" aria-label="Assistant conversation" aria-live="polite">
        {turns.filter(turn => assistant.allowed.includes(turn.category) && assistant.allowed.includes(turn.task)
          && (turn.context?.record?.type !== 'repair' || assistant.can('repairs.view'))).map(turn => (
          <article className="ai-assist-turn" key={turn.id}>
            <div className="ai-assist-message ai-assist-message--user"><small>You</small><p>{turn.text}</p></div>
            <div className="ai-assist-message">
              <small>{categories.find(item => item.id === turn.category)?.label}{turn.context?.label && ' · ' + turn.context.label}</small>
              {response(turn)}
              <div className="ai-assist-actions">
                {(turn.state === 'error' || turn.state === 'cancelled') && <Button size="small" disabled={pending} onClick={() => void run(turn)}>Retry request</Button>}
                {turn.result && resultText(turn.result) && <Button size="small" variant="ghost" onClick={async () => {
                  try { await navigator.clipboard.writeText(resultText(turn.result!)); setNotice('Response copied.') }
                  catch { setNotice('Clipboard is unavailable. You can select the response text to copy it.') }
                }}>Copy response</Button>}
              </div>
            </div>
          </article>
        ))}
      </div>
      {!turns.some(turn => turn.category === category) && <section className="ai-assist-suggestions" aria-label="Suggested prompts">
        <h4>Try asking</h4>
        {entry.prompts.map(prompt => {
          const suggestion = suggestedTask(category, prompt, permittedTasks[0])
          if (!permittedTasks.includes(suggestion)) return null
          return <Button key={prompt} size="small" disabled={pending} onClick={() => {
            setTaskSelection({ category, task: suggestion })
            if (suggestion === 'compatibility') send(prompt, suggestion)
            else { setInput(prompt); textarea.current?.focus() }
          }}>{prompt}</Button>
        })}
      </section>}
    </div>
    {notice && <p className="ai-assist-notice" role="status">{notice}</p>}
    <form ref={composer} className="ai-assist-composer" onSubmit={submit} aria-label="Assistant composer">
      {(category === 'sales' || category === 'repair') && <small className="muted-text">Use hardware requirements only. Leave out customer details.</small>}
      <textarea ref={textarea} aria-label="Message AI Assist" placeholder={task === 'compatibility' ? 'Describe what you want to check' : 'Message AI Assist…'} rows={2}
        value={input} maxLength={inputLimits[task]} onChange={event => setInput(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (!pending) send(input)
          }
        }} />
      {open && task === 'search' && <SearchControls key={context?.filters?.category ?? 'search'} stockAllowed={assistant.can('inventory.view')} fixedCategory={context?.filters?.category} />}
      <div className="ai-assist-actions">
        <span className="muted-text">{entry.label}</span>
        {task === 'search' && <select aria-label="Search mode" value={mode} onChange={event => setMode(event.target.value as SearchSelection)}>
          {searchModes.map(value => <option key={value} value={value}>{value}</option>)}
          {compareEnabled && <option value="compare">Compare modes</option>}
        </select>}
        {task === 'compatibility' && <Button size="small" disabled={pending} onClick={() => send('Select components for compatibility')}>Select components</Button>}
        {task === 'build' && <Button size="small" disabled={pending} onClick={() => {
          setTurns(previous => [...previous.slice(-19), { id: ++nextId.current, category, task, text: 'Enter requirements manually',
            mode, state: 'done', result: { type: 'build', intake: { status: 'manual', questions: [], steps: [] } } }])
        }}>Enter manually</Button>}
        {pending ? <Button size="small" onClick={cancel}>Cancel request</Button>
          : <Button type="submit" variant="primary" size="icon" aria-label="Send message" disabled={input.trim().length < 3 || input.trim().length > inputLimits[task]}><Send /></Button>}
      </div>
    </form>
  </dialog>, document.body)
}
