// Descriptions are stored whole, except the very long ones. What decides whether an offer fits (length, start) is often
// written at the very end: those passages are kept.

const MAX = 12_000
const MAX_TAIL = 500
const USEFUL =
  /dur[ée]e|duration|\d ?(?:mois|months?|semaines|weeks)\b|\b(?:six|trois|quatre|cinq|douze|three|four|five|twelve)[ -](?:mois|months?)\b|d[ée]but\w* (?:souhait|pr[ée]vu|du|en|:)|d[ée]marrage|date de d[ée]but|start(?:ing)? date|[àa] partir d|d[èe]s que possible|fin d.[ée]tudes|c[ée]sure|\bPFE\b|derni[èe]re ann[ée]e|summer|\b20(?:2[6-9]|3\d)\b/gi

export function condense(description: string) {
  if (description.length <= MAX) return description
  const tail = description.slice(MAX)
  let kept = ''
  let end = 0
  for (const match of tail.matchAll(USEFUL)) {
    const from = Math.max(end, match.index - 60)
    const to = Math.min(tail.length, match.index + match[0].length + 60)
    if (to <= end) continue
    const passage = tail.slice(from, to)
    if (kept.length + passage.length > MAX_TAIL) break
    kept += from > end || !kept ? ` … ${passage}` : passage
    end = to
  }
  return description.slice(0, MAX) + kept
}
