// "La mission" on the phone: a few passages of the ad, as written. No AI, nothing invented.

const LEAD =
  /(?:(?:vos|tes|les|principales|the)\s+(?:principales\s+)?(?:missions?|responsabilit[ée]s)|(?:votre|ton|your)\s+(?:r[ôo]le|mission|quotidien|role|impact)|missions? (?:principales|confi[ée]es)|descriptif du poste|description du poste|what you.ll do|key responsibilities|responsibilities|vous serez (?:amen[ée]|en charge)|vous aurez pour)/gi
const STOP =
  /(?:(?:votre|ton|le|your)\s+profil(?!age)|profil (?:recherch[ée]|souhait[ée]|du candidat)|qualifications\b|comp[ée]tences (?:requises|attendues|recherch[ée]es)|qui [êe]tes[- ]vous|vous (?:[êe]tes|pr[ée]parez|suivez|justifiez) (?:[ée]tudiant|une? |actuellement|en |titulaire)|tu (?:es|pr[ée]pares) |formation (?:recherch[ée]e|requise|:)|what you.ll bring|your background|avantages|pourquoi nous rejoindre|informations compl[ée]mentaires)/i

const MAX_ITEMS = 4
const MAX_LENGTH = 170

function cut(value: string) {
  if (value.length <= MAX_LENGTH) return value
  const start = value.slice(0, MAX_LENGTH - 1)
  return `${start.slice(0, Math.max(start.lastIndexOf(' '), MAX_LENGTH / 2)).replace(/[\s,;:(]+$/, '')}…`
}

/** What the person will do: "Développer…", "Analyse des…", "Vous participerez…", "Build…". */
const ACTION =
  /^(?:\p{Lu}\p{Ll}+(?:er|ir|re)\b|(?:la |l['’])?\p{L}+(?:tion|ment|yse|vi)\b|(?:vous|tu) (?!(?:[êe]tes|aimez|souhaitez|r[êe]vez|avez|es|aimes|as|cherchez)\b)|(?:participat|support|build|develop|design|analy|automate|improve|monitor|assist|create|maintain|contribute|work|help|use|refactor|prepare|perform)\p{L}*)/iu

const GLUED = 'Vous|Votre|Vos|Nous|Notre|Tu|Ton|Tes|Au|En|Les|Le|La|Dans|Rattach|Int[ée]gr|Dévelop|Analys|Particip|You|Your|The|We|L[\'’]'
const BREAKS = new RegExp(
  String.raw`\s*[•·▪●➢✓\n]\s*|;\s+|\s+[-–]\s+(?=\p{Lu})|(?<=[\p{Ll}\d)][.!?;:])\s*(?=[\p{Lu}-])|(?<=\s[!?:])\s*(?=\p{Lu})|(?<=[\p{Ll})])(?=(?:(?:${GLUED})\p{Ll}*|\p{Lu}\p{Ll}{2,}(?:er|ir|re))\b)`,
  'u',
)

// Titles, sentences and bullets are often glued once the page is flattened: "client.Développer", "missionsVous".
const passages = (section: string) =>
  section
    .replace(/[\u200b\u200d\ufe0f]/g, '')
    .split(BREAKS)
    .map((item) => item.replace(/^[\s\-–:*.,)]+/, '').replace(/[\s;:.,!]+$/, '').trim())
    // A cut sentence, a title or a label says nothing.
    .filter((item) => item.length >= 25 && item.split(/\s+/).length >= 4 && /^\p{Lu}/u.test(item) && !/ (?:suivant\p{L}*|à|de|pour)$/iu.test(item))

/** One passage per line. Empty when the ad does not say. */
export function missionSummary(description: string) {
  const text = description.trim()
  let best: { actions: number; items: string[] } = { actions: 0, items: [] }
  for (const lead of text.matchAll(LEAD)) {
    const rest = text.slice(lead.index + lead[0].length, lead.index + 2500)
    const stop = rest.slice(40).search(STOP)
    const found = passages(stop >= 0 ? rest.slice(0, stop + 40) : rest)
    const first = found.findIndex((item) => ACTION.test(item))
    if (first < 0) continue
    const items = found.slice(first, first + MAX_ITEMS)
    const actions = items.filter((item) => ACTION.test(item)).length
    if (actions > best.actions) best = { actions, items }
  }
  return best.items.map(cut).join('\n')
}
