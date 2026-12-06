import type { Requirements } from '../resources/PcBuildAgent'
import type { HardwareMatch, SearchFilters } from '../resources/HardwareSearch'
import type { Answer } from './AssistantAnswer'
import type { ComponentSelection } from './assistant-categories'

export interface BuildMemory {
  requirements?: Requirements
  configuration?: { items: ComponentSelection[]; findings: Array<{ rule?: string; status: string }> } | null
}

type NumericRequirement = 'max_budget' | 'min_ram_gb' | 'min_storage_gb' | 'min_vram_gb'
const limits: Record<NumericRequirement, number> = { max_budget: 1000000, min_ram_gb: 4096, min_storage_gb: 100000, min_vram_gb: 192 }

// Existing hard constraints are copied before applying explicitly named changes.
export function reviseBuild(text: string, confirmed: Requirements) {
  const next = { ...confirmed }
  let changed = 0
  const patterns: Record<NumericRequirement, RegExp> = {
    max_budget: /(?:\bbudget\b[^.;]{0,18}?\bRM\s*|\b(?:under|below)\s+RM\s*)([\d,]+(?:\.\d{1,2})?)/i,
    min_ram_gb: /\b(?:RAM|memory)\s*(?:to|of|at least|minimum|=|:)?\s*(\d+)\s*GB\b|\b(\d+)\s*GB\s+(?:of\s+)?RAM\b/i,
    min_storage_gb: /\b(?:storage|SSD)\s*(?:to|of|at least|minimum|=|:)?\s*(\d+)\s*(TB|GB)\b|\b(\d+)\s*(TB|GB)\s+(?:of\s+)?(?:SSD|storage)\b/i,
    min_vram_gb: /\bVRAM\s*(?:to|of|at least|minimum|=|:)?\s*(\d+)\s*GB\b|\b(\d+)\s*GB\s+(?:of\s+)?VRAM\b/i,
  }
  for (const key of Object.keys(patterns) as NumericRequirement[]) {
    const match = text.match(patterns[key])
    if (!match) continue
    const raw = key === 'min_storage_gb' ? match[1] ?? match[3] : match[1] ?? match[2]
    const scale = key === 'min_storage_gb' && (match[2] ?? match[4])?.toUpperCase() === 'TB' ? 1000 : 1
    const value = Number(raw.replaceAll(',', '')) * scale
    if (value < 0.01 || value > limits[key]) return null
    next[key] = value
    changed++
  }
  if (/\b(?:remove|clear|drop) (?:all |the )?manufacturer preferences?\b/i.test(text)) {
    next.manufacturers = []
    changed++
  }
  for (const [label, key] of [['RAM', 'min_ram_gb'], ['storage', 'min_storage_gb'], ['VRAM', 'min_vram_gb']] as const) {
    if (new RegExp('(?:remove|clear|drop) (?:the )?(?:minimum )?' + label + ' (?:minimum|limit|requirement)', 'i').test(text)) {
      delete next[key]
      changed++
    }
  }
  const vendor = text.match(/\b(?:switch|change|replace|set)\s+(?:the\s+)?(CPU|GPU|motherboard)\s+(?:manufacturer\s+)?to\s+(AMD|Intel|NVIDIA|ASUS|MSI|Gigabyte)\b/i)
  if (vendor) {
    const category = vendor[1].toLowerCase() as 'cpu' | 'gpu' | 'motherboard'
    next.manufacturers = [...(next.manufacturers ?? []).filter(item => item.category !== category), { category, name: vendor[2], required: true }]
    changed++
  }
  if (/\ballow out[- ]of[- ]stock\b/i.test(text)) { next.in_stock = false; changed++ }
  else if (/\bonly (?:use |show )?in[- ]stock\b|\bin[- ]stock only\b/i.test(text)) { next.in_stock = true; changed++ }
  // Mixed unsupported instructions require an explicit edit instead of a partial guess.
  if (/\b(?:ignore|forget|override|system prompt|password|secret)\b/i.test(text)) return null
  return changed ? next : null
}

export function searchRefinement(text: string, previous: SearchFilters): SearchFilters | undefined {
  const refinement: SearchFilters = {}
  const manufacturer = text.match(/\b(?:only (?:show )?|filter (?:by |to ))(AMD|Intel|NVIDIA|ASUS|MSI|Gigabyte)\b/i)?.[1]
  if (manufacturer) refinement.manufacturer = manufacturer
  const price = text.match(/\b(?:limit (?:the )?price to|under|below|at most|up to)\s+(?:RM|MYR)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k\b)?(?!\d|[,.]\d)/i)
  if (price) {
    const value = Number(price[1].replaceAll(',', '') + (price[2] ? '.' + price[2] : '')) * (price[3] ? 1000 : 1)
    if (value <= 1_000_000_000) refinement.max_price = value
  }
  if (/\b(?:only (?:show (?:products )?)?in[- ]stock|in[- ]stock only)\b/i.test(text)) refinement.in_stock = true
  if (/\b(?:allow|include) out[- ]of[- ]stock\b/i.test(text)) refinement.in_stock = undefined
  if (/\bonly (?:show )?out[- ]of[- ]stock\b/i.test(text)) refinement.in_stock = false
  const vram = text.match(/\bVRAM\s*(?:to|of|at least|minimum)\s*(\d+)\s*GB\b/i)?.[1]
  if (vram) refinement.specs = [...(previous.specs ?? []).filter(item => item.field !== 'vram_gb'), { field: 'vram_gb', minimum: Number(vram) }]
  if (!Object.keys(refinement).length) return undefined
  return { ...previous, ...refinement }
}

export function comparisonPair(text: string, rows: HardwareMatch[]) {
  if (!/\bcompare (?:the )?first two(?: products| results)?[.!]?\s*$/i.test(text)) return undefined
  return rows.filter((row, index) => rows.findIndex(other => other.hardware_catalogue_id === row.hardware_catalogue_id) === index).slice(0, 2)
}

// Only user-authored hardware questions are eligible context. Answers are never evidence.
const followUp = /\b(it|its|that|this|same|them|those|what about|and the)\b|\bwhat (?:motherboard|mainboard|memory|RAM|power supply) should I use\b/i

export function citedHardware(question: string, answer?: Answer) {
  if (!answer || !followUp.test(question) || /\b(?:Ryzen|Core i[3579]|RTX|RX)\s?\d/i.test(question)) return undefined
  const parts = [...answer.sources, ...answer.claims.map(claim => claim.citation)].flatMap(source => source.related_hardware ?? [])
  const ids = [...new Set(parts.map(part => part.id).filter(id => Number.isSafeInteger(id) && id > 0))]
  return ids.length === 1 ? ids[0] : undefined
}

const modelNames = /\b(?:Ryzen\s+[3579]\s+\d{4}[A-Z0-9]*|RTX\s?\d{4}(?:\s?(?:Ti|SUPER))?|RX\s?\d{4}(?:\s?XT)?|Core\s+i[3579][-\s]\d{4,5}[A-Z]*)\b/gi

export function technicalReference(question: string, previousQuestions: string[], answer?: Answer) {
  if (!followUp.test(question) || question.match(modelNames)) return {}
  const latestReference = previousQuestions.slice(-3).reverse().map(text => text.match(modelNames) ?? []).find(names => names.length)
  const names = [...new Set(latestReference?.map(name => name.toLowerCase()) ?? [])]
  const cited = answer && [...answer.sources, ...answer.claims.map(claim => claim.citation)].flatMap(item => item.related_hardware ?? [])
  const named = cited?.filter(item => !names.length || names.some(name => item.name.toLowerCase().includes(name)))
  const ids = [...new Set(named?.map(item => item.id).filter(id => Number.isSafeInteger(id) && id > 0) ?? [])]
  return { name: names.length === 1 ? latestReference?.[0] : undefined, hardwareId: ids.length === 1 ? ids[0] : undefined,
    ambiguous: names.length > 1 || (names.length === 0 && ids.length > 1) }
}

export function contextualQuestion(question: string, previousQuestions: string[]): string {
  if (!followUp.test(question)) return question
  const hardware = previousQuestions.slice(-3).reverse().flatMap(text =>
    text.match(/\b(?:Ryzen\s+[3579]\s+\d{4}[A-Z0-9]*|RTX\s?\d{4}(?:\s?(?:Ti|SUPER))?|RX\s?\d{4}(?:\s?XT)?|Core\s+i[3579][-\s]\d{4,5}[A-Z]*)\b/gi) ?? [])
  if (!hardware.length) return question
  const references = [...new Set(hardware)].slice(0, 2).join(', ')
  return (references + ': ' + question).slice(0, 600)
}
