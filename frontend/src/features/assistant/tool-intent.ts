export function toolIntent(text: string) {
  const request = text.trim().replace(/[.?!]+$/, '')
  if (/^(?:replace|swap) (?:the )?GPU (?:with|for) (?:a )?cheaper (?:one|GPU)$/i.test(request)) return 'cheaper_gpu'
  if (/^(?:transfer|use|open) (?:this |the |selected )*(?:configuration|build) (?:to|in|as) (?:a )?(?:sales |sale )draft$/i.test(request)) return 'draft'
  if (/^(?:check (?:whether|if) this motherboard is compatible|is this motherboard compatible)$/i.test(request)) return 'board'
  if (/^(?:check (?:the )?(?:current )?stock|is (?:it|this) in stock)$/i.test(request)) return 'stock'
  if (/^(?:check (?:the )?(?:current )?(?:price|prices)|what is (?:the|its) price)$/i.test(request)) return 'prices'
  if (/^(?:show (?:the )?product details|show details for this product)$/i.test(request)) return 'details'
  return undefined
}

export function requestedSort(text: string) {
  if (/\b(?:sort by price ascending|lowest price first|cheapest first)\b/i.test(text)) return 'price_asc'
  if (/\b(?:sort by price descending|highest price first|most expensive first)\b/i.test(text)) return 'price_desc'
  if (/\b(?:sort by name|sort alphabetically)\b/i.test(text)) return 'name'
  return undefined
}
