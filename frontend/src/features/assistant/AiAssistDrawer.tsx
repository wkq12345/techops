import { History, Maximize2, Minimize2, Plus, Send, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { CompatibilityFindings, HardwareCompatibility } from '../resources/HardwareCompatibility'
import { HardwareResults, searchFilters, searchModes, type HardwareMatch, type SearchFilters, type SearchMode } from '../resources/HardwareSearch'
import { PcBuildAgent, extractBuildRequirements, type Intake, type Candidate, type BuildSaleCandidate } from '../resources/PcBuildAgent'
import { AssistantAnswer, answerText, type Answer } from './AssistantAnswer'
import { categories, tasksFor, taskLabels, type Category, type Context, type Task } from './assistant-categories'
import { SearchControls, readSearchControls } from './SearchControls'
import { useAiAssist } from './AiAssistProvider'
import { comparisonPair, reviseBuild, searchRefinement, technicalReference } from './conversation-memory'
import { runTools, toolData, toolLabels, type ToolEvent, type ToolName } from './tool-client'
import { requestedSort, toolIntent } from './tool-intent'
import { useConversation } from './use-conversation'
import './ai-assist.css'

type SearchSelection = SearchMode | 'compare'
const compareEnabled = import.meta.env.DEV || import.meta.env.VITE_HARDWARE_SEARCH_COMPARE === 'true'

type Result = { type: 'technical'; answer: Answer } | { type: 'search'; groups: Array<{ mode: SearchMode; rows: HardwareMatch[] }>; filters: SearchFilters; query?: string }
  | { type: 'clarification'; message: string } | { type: 'comparison'; rows: HardwareMatch[] }
  | { type: 'facts'; rows: ProductFact[] } | { type: 'alternatives'; rows: Replacement[] }
  | { type: 'build'; intake: Intake } | { type: 'compatibility'; check?: { status: string; results: Parameters<typeof CompatibilityFindings>[0]['results'] } }

interface ProductFact {
  product_id: number; name: string; sku: string; description?: string; selling_price?: string | null; available_quantity?: number | null
}
interface Replacement { item: { product_id: number; name: string; offer: { unit_price: string } }; pricing: { mapped_subtotal: string } }

interface Turn {
  id: string
  category: Category
  task: Task
  text: string
  context?: Omit<Context, 'selectProduct' | 'overlay'>
  mode: SearchSelection
  searchOverrides?: SearchFilters
  result?: Result
  events?: ToolEvent[]
  restored?: boolean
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
  const session = useConversation<Turn>(saved => {
    setTurns(saved.map(turn => ({ ...turn, restored: true })))
    const last = saved.findLast(turn => assistant.allowed.includes(turn.category) && assistant.allowed.includes(turn.task))
    setTaskSelection(last ? { category: last.category, task: last.task } : undefined)
    if (last) choose(last.category)
  })
  const [showHistory, setShowHistory] = useState(false)
  const [rename, setRename] = useState(false)
  const [title, setTitle] = useState('')
  const [input, setInput] = useState('')
  const [taskSelection, setTaskSelection] = useState<{ category: Category; task: Task }>()
  const [mode, setMode] = useState<SearchSelection>('hybrid')
  const [clearPending, setClearPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [draftPending, setDraftPending] = useState(false)
  const [picking, setPicking] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const composer = useRef<HTMLFormElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const inFlight = useRef<AbortController | null>(null)
  const draftRequest = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const modal = Boolean(context?.overlay)
  const entry = categories.find(item => item.id === category)!
  const permittedTasks = tasksFor(category).filter(task => assistant.allowed.includes(task))
  const task = taskSelection?.category === category && permittedTasks.includes(taskSelection.task) ? taskSelection.task : permittedTasks[0]
  const pending = turns.some(turn => turn.state === 'pending')
  const latestBuild = turns.findLast(turn => turn.result?.type === 'build')?.id
  const [processingBuild, setProcessingBuild] = useState(false)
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
    return () => { mounted.current = false; inFlight.current?.abort(); draftRequest.current?.abort() }
  }, [])
  useEffect(() => {
    if (open && history.current) history.current.scrollTop = history.current.scrollHeight
  }, [open, turns.length, pending])

  function reset(discard = false) {
    if (!session.start(discard)) return
    inFlight.current?.abort()
    inFlight.current = null
    draftRequest.current?.abort()
    setTurns([])
    setCategoryChosen(false)
    setInput('')
    setNotice('')
    setClearPending(false)
    setShowHistory(false)
    setRename(false)
    setTaskSelection(undefined)
    textarea.current?.focus()
  }

  async function run(turn: Turn) {
    if (inFlight.current || session.busy || processingBuild || !assistant.allowed.includes(turn.category) || !assistant.allowed.includes(turn.task)) return
    setNotice('')
    const controller = new AbortController()
    inFlight.current = controller
    setTurns(previous => previous.some(item => item.id === turn.id)
      ? previous.map(item => item.id === turn.id ? { ...turn, state: 'pending' } : item)
      : [...previous.slice(-49), turn])
    const events: ToolEvent[] = []
    async function execute<T>(tool: ToolName, args: object) {
      const [outcome] = await runTools<T>([{ tool, arguments: args }], controller.signal)
      const { data: _data, ...event } = outcome
      events.push(event)
      return toolData(outcome)
    }
    try {
      let result: Result
      const earlier = turns.findIndex(item => item.id === turn.id)
      const preceding = turns.slice(0, earlier < 0 ? turns.length : earlier)
        .filter(item => item.state === 'done' && item.category === turn.category && item.task === turn.task)
      const previous = preceding.at(-1)
      const intent = toolIntent(turn.text)
      const lastSearch = turns.slice(0, earlier < 0 ? turns.length : earlier).findLast(item => item.state === 'done' && item.category === turn.category && item.result?.type === 'search')?.result
      const lastMatches = lastSearch?.type === 'search' ? lastSearch.groups[0]?.rows ?? [] : []
      const config = session.working.configuration?.items ?? previous?.context?.components
      if (intent === 'draft' && (turn.category === 'build' || turn.category === 'sales') && assistant.allowed.includes('build')) {
        result = { type: 'clarification', message: 'Choose a reviewed build and select “Use selected build in sales draft” to recheck current stock and prices. If you reopened this chat, generate a fresh preview first.' }
      } else if (intent === 'cheaper_gpu' && turn.task === 'build') {
        const requirements = session.working.requirements
        const index = config?.findIndex(item => item.category === 'gpu') ?? -1
        const gpu = config?.[index]?.product_id
        if (!config || !gpu || config.filter(item => item.category === 'gpu').length !== 1 || requirements?.max_budget == null) {
          result = { type: 'clarification', message: 'Generate a reviewed build with one GPU and a budget first.' }
        } else if ([...requirements.required_ids ?? [], ...requirements.retained_ids ?? []].includes(gpu)) {
          result = { type: 'clarification', message: 'The selected GPU is required or retained. Review the build requirements before replacing it.' }
        } else {
          result = { type: 'alternatives', rows: await execute<Replacement[]>('find_alternatives', {
            items: config, replace_index: index, max_budget: requirements.max_budget, in_stock: requirements.in_stock ?? true, cheaper: true,
            min_vram_gb: requirements.min_vram_gb, manufacturers: requirements.manufacturers?.filter(item => item.category === 'gpu' && item.required).map(item => item.name),
          }) }
        }
      } else if (intent === 'stock' || intent === 'prices' || intent === 'details') {
        const record = turn.context?.record
        const matchedIds = lastMatches.flatMap(row => row.linked_product_id ? [row.linked_product_id] : [])
        const contextualIds = turn.task === 'build' ? config?.map(item => item.product_id) ?? [] : matchedIds
        const ids = record?.type === 'product' ? [record.id] : record ? [] : [...new Set(contextualIds)].slice(0, 8)
        if (!ids.length || (intent === 'details' && ids.length !== 1)) {
          result = { type: 'clarification', message: 'Open a product or run a search with a matching business product first.' }
        } else if (intent === 'stock' && !assistant.can('inventory.view')) {
          result = { type: 'clarification', message: 'Checking stock requires inventory access.' }
        } else {
          result = { type: 'facts', rows: await execute<ProductFact[]>(intent === 'stock' ? 'check_stock' : intent === 'prices' ? 'get_prices' : 'get_product_details', { product_ids: ids }) }
        }
      } else if (turn.task === 'compatibility' || (intent === 'board' && assistant.allowed.includes('compatibility'))) {
        const components = turn.context?.components ?? config
        const namedBoard = turn.context?.record?.type !== 'product' || components?.some(item => item.category === 'motherboard' && item.product_id === turn.context?.record?.id)
        const check = intent === 'board' && namedBoard && components?.some(item => item.category === 'motherboard')
          ? await execute<{ status: string; results: Parameters<typeof CompatibilityFindings>[0]['results'] }>('validate_compatibility', { items: components, scope: 'relationships' }) : undefined
        if (components?.length) turn = { ...turn, context: turn.context ?? { label: 'Saved components' } }
        if (components?.length && turn.context) turn = { ...turn, context: { ...turn.context, components } }
        result = intent === 'board' && !check
          ? { type: 'clarification', message: 'Select the motherboard and the other components in Compatibility Check, or open it from a reviewed build.' }
          : { type: 'compatibility', check }
      } else if (turn.task === 'technical') {
        const record = turn.context?.record ?? previous?.context?.record
        if (record?.type === 'repair' && !assistant.can('repairs.view')) throw new Error('Missing repair access')
        const questions = preceding.filter(item => !record || (item.context?.record?.id === record.id && item.context?.record?.type === record.type))
          .slice(-3).map(item => item.text)
        if (!turn.context?.record && record) turn = { ...turn, context: { label: 'Saved record', record } }
        const reference = record ? {} : technicalReference(turn.text, questions, previous?.result?.type === 'technical' ? previous.result.answer : undefined)
        const hardwareId = reference.hardwareId
        const question = reference.name && !hardwareId ? (reference.name + ': ' + turn.text).slice(0, 600) : turn.text
        result = reference.ambiguous ? { type: 'clarification', message: 'Which model do you mean? Enter its model name or open the product first.' }
          : { type: 'technical', answer: await execute<Answer>('retrieve_knowledge', { question, ...(record ? { context: record } : hardwareId ? { hardware_id: hardwareId } : {}) }) }
      } else if (turn.task === 'build') {
        const requirements = session.working.requirements
          ?? (previous?.result?.type === 'build' ? previous.result.intake.requirements : undefined)
        if (requirements) {
          const revision = reviseBuild(turn.text, requirements)
          result = revision ? { type: 'build', intake: { status: 'review', questions: [], requirements: revision, steps: [] } }
            : { type: 'clarification', message: 'Which requirement should change? Specify the field and value, edit the last review card, or start a new chat for a different build.' }
        } else {
          result = { type: 'build', intake: await extractBuildRequirements(turn.text, controller.signal) }
        }
      } else {
        const previousSearch = preceding.findLast(item => item.result?.type === 'search')?.result
        const searchMemory = previousSearch?.type === 'search' ? previousSearch : undefined
        const pair = comparisonPair(turn.text, searchMemory?.groups[0]?.rows ?? [])
        if (pair) {
          result = pair.length === 2 ? { type: 'comparison', rows: await execute<HardwareMatch[]>('compare_products', { parts: pair.map(row => ({ catalogue_id: row.hardware_catalogue_id, ...(row.linked_product_id ? { product_id: row.linked_product_id } : {}) })) }) }
            : { type: 'clarification', message: 'Run a product search with at least two results first.' }
        } else {
          const refinement = searchMemory && searchRefinement(turn.text, searchMemory.filters)
          const filters = { ...(refinement ?? searchFilters(turn.text, turn.context?.filters)), ...turn.searchOverrides, ...Object.fromEntries(
            Object.entries(turn.context?.filters ?? {}).filter(([, value]) => value != null),
          ) }
          const sort = requestedSort(turn.text)
          if (sort && searchMemory && !refinement) Object.assign(filters, searchMemory.filters, turn.searchOverrides, turn.context?.filters)
          if (filters.in_stock !== undefined && !assistant.can('inventory.view')) throw new Error('Stock filtering requires inventory access')
          const query = (refinement || sort) && searchMemory ? searchMemory.query ?? turn.text : turn.text
          const modes = turn.mode === 'compare' ? searchModes : [turn.mode]
          const outcomes = await runTools<HardwareMatch[]>(modes.map(mode => ({
            tool: 'search_products', arguments: { query, filters, mode, sort, limit: turn.mode === 'compare' ? 5 : 8 },
          })), controller.signal)
          const groups = outcomes.flatMap(({ data, ...event }, index) => {
            events.push(event)
            return event.status === 200 && data !== null ? [{ mode: modes[index], rows: data }] : []
          })
          if (!groups.length) throw new Error('Search unavailable')
          result = { type: 'search', groups, filters, query }
        }
      }
      if (!controller.signal.aborted) {
        const completed: Turn = { ...turn, restored: false, result, state: 'done', events: events.length ? events : undefined }
        setTurns(previous => previous.map(item => item.id === turn.id ? completed : item))
        const { restored: _restored, ...save } = completed
        session.persist(save)
      }
    } catch {
      if (!controller.signal.aborted) {
        const failed: Turn = { ...turn, result: undefined, state: 'error', events: events.length ? events : undefined }
        setTurns(previous => previous.map(item => item.id === turn.id ? failed : item))
        const { restored: _restored, ...save } = failed
        session.persist(save)
      }
    } finally {
      if (inFlight.current === controller) inFlight.current = null
    }
  }

  function send(text: string, requestedTask = task, selectedContext = context) {
    if (requestedTask && taskSelection?.category !== category) {
      const inferred = suggestedTask(category, text, requestedTask)
      if (permittedTasks.includes(inferred)) requestedTask = inferred
    }
    if (inFlight.current || session.busy || processingBuild || !requestedTask || text.trim().length < 3 || text.trim().length > inputLimits[requestedTask]) return
    const snapshot = selectedContext && {
      label: selectedContext.label, record: selectedContext.record, components: selectedContext.components, filters: selectedContext.filters,
    }
    if (requestedTask === 'search' && composer.current && !composer.current.reportValidity()) return
    const searchOverrides = requestedTask === 'search' && composer.current ? readSearchControls(composer.current) : undefined
    setInput('')
    void run({ id: crypto.randomUUID(), category, task: requestedTask, text: text.trim(), context: snapshot, mode, searchOverrides, state: 'pending' })
  }

  function cancel() {
    inFlight.current?.abort()
    inFlight.current = null
    const current = turns.find(turn => turn.state === 'pending')
    if (current) {
      const { restored: _restored, ...pendingTurn } = current
      const cancelled: Turn = { ...pendingTurn, state: 'cancelled' }
      setTurns(previous => previous.map(turn => turn.id === current.id ? cancelled : turn))
      session.persist(cancelled)
    }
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

  async function prepareSale(candidate: BuildSaleCandidate) {
    if (draftRequest.current) return
    const controller = new AbortController()
    draftRequest.current = controller
    setDraftPending(true)
    setNotice('Revalidating the sales draft…')
    try {
      const [outcome] = await runTools<{ sale_draft: string; items: Array<{ product_id: number; quantity: number }> }>([{ tool: 'prepare_sales_draft', arguments: { sale_draft: candidate.sale_draft, confirmed: true } }], controller.signal)
      const { sale_draft, items } = toolData(outcome)
      const purchased = candidate.items.filter(item => !item.retained)
      if (purchased.length !== items.length || purchased.some((item, index) =>
        item.product_id !== items[index].product_id || item.quantity !== items[index].quantity,
      )) throw new Error('Draft items changed')
      if (!mounted.current || controller.signal.aborted) return
      setNotice('')
      assistant.close()
      navigate('/modules/sales-orders', { state: { buildSaleDraft: { ...candidate, sale_draft } } })
    } catch {
      if (mounted.current && !controller.signal.aborted) setNotice('The draft could not be revalidated. Generate a fresh preview and review current prices and stock.')
    } finally {
      if (draftRequest.current === controller) draftRequest.current = null
      if (mounted.current) setDraftPending(false)
    }
  }

  function response(turn: Turn) {
    if (!assistant.allowed.includes(turn.category) || !assistant.allowed.includes(turn.task)) return null
    if (turn.context?.record?.type === 'repair' && !assistant.can('repairs.view')) return null
    if (turn.state === 'pending') return <p role="status">Processing your request…</p>
    if (turn.state === 'cancelled') return <p role="status">Request cancelled in this workspace.</p>
    if (turn.state === 'error') return <p role="alert">{turn.events?.some(event => event.status === 504) ? 'The tool timed out. Retry or continue in the corresponding module.' : turn.events?.some(event => event.status === 429) ? 'The tool is busy. Wait briefly before retrying.' : 'Unable to complete this request. Retry or continue in the corresponding module.'}</p>
    const result = turn.result
    if (!result) return null
    if (result.type === 'clarification') return <p role="status">{result.message}</p>
    if (result.type === 'comparison') {
      const fields = [...new Set(result.rows.flatMap(row => Object.keys(row.specifications)))].sort()
      const spec = (value: unknown) => value === null || value === undefined || typeof value === 'object' ? '—' : String(value)
      return <div className="ai-assist-comparison">
        <table>
          <thead><tr><th scope="col">Specification</th>{result.rows.map(row => <th key={row.hardware_catalogue_id} scope="col">{row.name}</th>)}</tr></thead>
          <tbody>{fields.map(field => <tr key={field}><th scope="row">{field.replaceAll('_', ' ')}</th>
            {result.rows.map(row => <td key={row.hardware_catalogue_id}>{spec(row.specifications[field])}</td>)}
          </tr>)}</tbody>
        </table>
        {!fields.length && <p>No comparable specifications are available.</p>}
      </div>
    }
    if (result.type === 'facts') return turn.restored ? <p>Request a fresh check for current product information.</p> : <ul>
      {result.rows.map(row => <li key={row.product_id}><strong>{row.name}</strong> · {row.sku}
        {row.description && <p>{row.description}</p>}
        {'selling_price' in row && <p>{row.selling_price == null ? 'Price unavailable' : 'RM ' + row.selling_price}</p>}
        {'available_quantity' in row && <p>{row.available_quantity == null ? 'Availability unknown' : row.available_quantity + ' available'}</p>}
      </li>)}
    </ul>
    if (result.type === 'alternatives') return turn.restored ? <p>Request a fresh replacement check for current prices and stock.</p> : <>
      <p>{result.rows.length ? 'Cheaper compatible options. Review the configuration again before applying a replacement.' : 'No cheaper replacement passed the current checks.'}</p>
      <ul>{result.rows.map(row => <li key={row.item.product_id}><strong>{row.item.name}</strong> · RM {row.item.offer.unit_price}</li>)}</ul>
    </>
    if (result.type === 'technical') return <AssistantAnswer answer={result.answer} repair={turn.category === 'repair' || turn.context?.record?.type === 'repair'} />
    if (result.type === 'compatibility') return <>{result.check && !turn.restored && <section><h4>Motherboard relationships · {result.check.status}</h4><CompatibilityFindings results={result.check.results} /></section>}<HardwareCompatibility orchestrated stockAllowed={assistant.can('inventory.view')}
      initial={turn.context?.components} onValidated={components => {
        const updated = { ...turn, context: { label: turn.context?.label ?? 'Checked components', ...turn.context, components } }
        setTurns(previous => previous.map(item => item.id === turn.id ? updated : item))
        const { restored: _restored, ...save } = updated
        session.persist(save)
      }} onApply={modal ? undefined : components => {
        assistant.close()
        navigate('/modules/pc-builds', { state: { aiComponents: components } })
      }} /></>
    if (result.type === 'build') return <PcBuildAgent orchestrated intake={result.intake} stale={turn.id !== latestBuild} locked={pending || session.busy || draftPending}
      onBusyChange={setProcessingBuild}
      onPreview={(requirements, candidate?: Candidate) => {
        const { restored: _restored, ...save } = turn
        session.persist(save, {
        requirements,
        configuration: candidate ? { items: candidate.items.map(({ product_id, category, quantity }) => ({ product_id, category, quantity })),
          findings: candidate.findings.map(({ rule, status }) => ({ rule, status })) } : null,
      })
      }}
      onSaleDraft={modal ? undefined : candidate => { void prepareSale(candidate) }}
      onBuildDraft={modal ? undefined : build => {
        assistant.close()
        navigate('/modules/pc-builds', { state: { aiBuild: build } })
      }}
      onValidate={assistant.allowed.includes('compatibility') ? candidate => {
        void run({ id: crypto.randomUUID(), category: 'compatibility', task: 'compatibility',
          text: 'Validate or replace components in the selected build', mode,
          context: { label: 'Generated build preview', components: candidate.items.map(item => ({
            product_id: item.product_id, category: item.category, quantity: item.quantity,
          })) }, state: 'pending' })
      } : undefined} />
    const filters = Object.entries(result.filters).filter(([, value]) => value !== undefined).map(([key, value]) => key === 'specs'
      ? (value as Array<{ field: string; minimum: number }>).map(spec => spec.field.replaceAll('_', ' ') + ' ≥ ' + spec.minimum).join(', ')
      : key.replaceAll('_', ' ') + ': ' + String(value))
    const compare = result.groups.length > 1
    return <>
      <p className="muted-text">{compare ? 'Search comparison' : result.groups[0].mode + ' search'}{filters.length > 0 && ' · ' + filters.join(' · ')}</p>
      {/\bwi[- ]?fi\b/i.test(turn.text) && <p className="muted-text">Wi-Fi is a ranking cue. Verify wireless support in the exact model specifications.</p>}
      {result.groups.map(group => <section key={group.mode} aria-label={group.mode + ' results'}>
        {compare && <h4>{group.mode}</h4>}
        {turn.restored && <p className="muted-text">Saved results. Run a fresh search for current prices and availability.</p>}
        <HardwareResults rows={turn.restored ? group.rows.map(row => ({ ...row, selling_price: null, in_stock: null })) : group.rows} compare={compare} busy={picking} onOpen={modal ? undefined : row => {
        assistant.close()
        navigate('/modules/products?record=' + row.linked_product_id)
      }} onSelect={!turn.restored && (context?.selectProduct || (!modal && productTarget)) ? select : undefined}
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
        <Button size="icon" variant="ghost" aria-label="New chat" title="New chat" disabled={pending || processingBuild || session.busy} onClick={() => {
          if (!session.unsaved || window.confirm('Discard unsaved changes and start a new chat?')) reset(session.unsaved)
        }}><Plus /></Button>
        <Button size="icon" variant="ghost" aria-label="Conversation history" title="Conversation history" disabled={pending || processingBuild || session.busy} onClick={() => {
          setShowHistory(!showHistory)
          if (!showHistory) void session.list(1)
        }}><History /></Button>
        <Button size="icon" variant="ghost" aria-label="Clear chat" title="Clear chat" disabled={pending || processingBuild || session.busy || session.unsaved || (!session.chat && !turns.length && !input)} onClick={() => setClearPending(true)}><Trash2 /></Button>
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
      {contextLabel && <span className="ai-assist-context" title={contextLabel}>Page context · {contextLabel}</span>}
      {session.chat && <span className="ai-assist-context">Conversation · {session.chat.title}{session.working.requirements && ' · confirmed build requirements'}</span>}
    </div>
    {session.working.configuration && <details className="ai-assist-saved-build">
      <summary>Saved build · {session.working.configuration.items.length} parts</summary>
      <ul>{session.working.configuration.items.map(item => <li key={item.category + ':' + item.product_id}>
        {item.category.toUpperCase()} · Product #{item.product_id} × {item.quantity}
      </li>)}</ul>
      {session.working.configuration.findings.filter(item => item.status !== 'compatible').map((item, index) =>
        <p key={index}>{item.rule?.replaceAll('_', ' ') ?? 'Compatibility'} · {item.status}</p>)}
      <p>Generate a fresh preview for current prices, stock and sales handoff.</p>
    </details>}
    {showHistory && <section className="ai-assist-history" aria-label="Saved conversations">
      <h4>Saved conversations</h4>
      {session.chat && (rename ? <form onSubmit={async event => {
        event.preventDefault()
        if (title.trim() && await session.rename(title.trim())) setRename(false)
      }}>
        <input aria-label="Conversation title" maxLength={100} required value={title} onChange={event => setTitle(event.target.value)} />
        <Button size="small" type="submit" disabled={session.busy}>Save title</Button>
      </form> : <Button size="small" onClick={() => { setTitle(session.chat!.title); setRename(true) }}>Rename conversation</Button>)}
      {session.history?.data.length === 0 && <p>No saved conversations.</p>}
      <ul>{session.history?.data.map(item => <li key={item.id}>
        <Button variant="ghost" size="small" aria-current={session.chat?.id === item.id || undefined} disabled={session.busy || session.unsaved} onClick={async () => {
          if (await session.resume(item.id)) {
            setShowHistory(false); setRename(false); setInput('')
          }
        }}><span>{item.title}</span><time dateTime={item.updated_at}>
          {new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(item.updated_at))}
        </time></Button>
      </li>)}</ul>
      {session.history && session.history.last_page > 1 && <div className="ai-assist-actions">
        <Button size="small" disabled={session.busy || session.history.current_page <= 1} onClick={() => void session.list(session.history!.current_page - 1)}>Previous chats</Button>
        <Button size="small" disabled={session.busy || session.history.current_page >= session.history.last_page} onClick={() => void session.list(session.history!.current_page + 1)}>More chats</Button>
      </div>}
    </section>}
    {session.error && <div className="ai-assist-notice" role="alert">{session.error}{session.unsaved && <>
      <Button size="small" onClick={() => void session.flush()}>Retry save</Button>
      {session.chat && <Button size="small" onClick={() => setShowHistory(true)}>Recover saved chat</Button>}
    </>}</div>}
    {showHistory && session.unsaved && session.chat && <Button size="small" onClick={async () => {
      if (window.confirm('Discard unsaved changes and reload the saved chat?') && await session.resume(session.chat!.id, true)) setShowHistory(false)
    }}>Reload saved chat</Button>}
    {clearPending && <div className="ai-assist-confirm" role="group" aria-label="Confirm clearing the chat">
      <p>Discard this conversation and its results?</p>
      <Button size="small" variant="danger" onClick={async () => {
        if (!session.chat) reset()
        else if (await session.remove()) { setClearPending(false); setInput(''); setRename(false) }
      }}>{session.chat ? 'Delete conversation' : 'Clear conversation'}</Button>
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
              {!turn.restored && turn.events?.length ? <ul className="ai-assist-tool-events" aria-label="Tool results">
                {turn.events.map((event, index) => <li key={index}>{toolLabels[event.tool]} · {event.status === 200 ? 'Completed' : event.executed ? 'Failed' : 'Skipped'}{event.executed ? ' · ' + event.duration_ms + ' ms' : ''}</li>)}
              </ul> : null}
              <div className="ai-assist-actions">
                {(turn.state === 'error' || turn.state === 'cancelled') && <Button size="small" disabled={pending || session.busy || processingBuild} onClick={() => void run(turn)}>Retry request</Button>}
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
        {task === 'build' && <Button size="small" disabled={pending || session.busy || processingBuild} onClick={() => {
          if (session.busy || processingBuild) return
          const turn: Turn = { id: crypto.randomUUID(), category, task, text: 'Enter requirements manually',
            mode, state: 'done', result: { type: 'build', intake: { status: 'manual', questions: [], steps: [], requirements: session.working.requirements } } }
          setTurns(previous => [...previous.slice(-49), turn])
          session.persist(turn)
        }}>Enter manually</Button>}
        {pending ? <Button size="small" onClick={cancel}>Cancel request</Button>
          : <Button type="submit" variant="primary" size="icon" aria-label="Send message" disabled={session.busy || processingBuild || input.trim().length < 3 || input.trim().length > inputLimits[task]}><Send /></Button>}
      </div>
    </form>
  </dialog>, document.body)
}
