import { normalize } from './scoring'

// Is an offer in one of the areas the person prefers? Sites write places in every possible way:
// "Puteaux, IDF, France", "Ile de France, ESSONNE (91)", "PARIS 9e", "MEUDON, France, 92360"…

const IDF_NAMES = [
  'ile de france', 'idf', 'region parisienne', 'greater paris', 'grand paris', 'paris', 'la defense', 'paris la defense',
  'seine et marne', 'yvelines', 'essonne', 'hauts de seine', 'seine saint denis', 'val de marne', "val d'oise", 'val d oise',
  // 92
  'antony', 'asnieres', 'asnieres sur seine', 'bagneux', 'bois colombes', 'boulogne billancourt', 'bourg la reine', 'chatenay malabry',
  'chatillon', 'chaville', 'clamart', 'clichy', 'colombes', 'courbevoie', 'fontenay aux roses', 'garches', 'gennevilliers',
  'issy les moulineaux', 'issy', 'la garenne colombes', 'le plessis robinson', 'levallois perret', 'levallois', 'malakoff', 'meudon',
  'meudon la foret', 'montrouge', 'nanterre', 'neuilly sur seine', 'puteaux', 'rueil malmaison', 'saint cloud', 'sceaux', 'sevres',
  'suresnes', 'vanves', 'velizy', 'ville d avray', 'villeneuve la garenne',
  // 93
  'aubervilliers', 'aulnay sous bois', 'bagnolet', 'bobigny', 'bondy', 'drancy', 'le bourget', 'le blanc mesnil', 'les lilas', 'montreuil',
  'noisy le grand', 'pantin', 'romainville', 'rosny sous bois', 'saint denis', 'saint ouen', 'saint ouen sur seine', 'tremblay en france', 'villepinte',
  // 94
  'alfortville', 'arcueil', 'cachan', 'champigny sur marne', 'charenton', 'charenton le pont', 'chevilly larue', 'creteil', 'fontenay sous bois',
  'fresnes', 'gentilly', 'ivry sur seine', 'le kremlin bicetre', 'maisons alfort', 'nogent sur marne', 'orly', 'rungis', 'saint mande',
  'saint maur des fosses', 'saint maurice', 'thiais', 'villejuif', 'vincennes', 'vitry sur seine',
  // 91
  'arpajon', 'bretigny sur orge', 'bruyeres le chatel', 'corbeil essonnes', 'courcouronnes', 'evry', 'evry courcouronnes', 'gif sur yvette',
  'lardy', 'les ulis', 'limours', 'lisses', 'longjumeau', 'marcoussis', 'massy', 'morangis', 'moissy cramayel', 'orsay', 'palaiseau', 'paris saclay', 'saclay',
  'savigny sur orge', 'villebon sur yvette', 'wissous',
  // 78
  'buc', 'chatou', 'conflans sainte honorine', 'elancourt', 'flins sur seine', 'guyancourt', 'le chesnay', 'le pecq', 'les loges en josas',
  'les mureaux', 'magny les hameaux', 'maisons laffitte', 'mantes la jolie', 'montigny le bretonneux', 'plaisir', 'poissy', 'saint germain en laye',
  'saint quentin en yvelines', 'sartrouville', 'trappes', 'velizy villacoublay', 'versailles', 'voisins le bretonneux',
  // 95
  'argenteuil', 'beauchamp', 'cergy', 'cergy pontoise', 'enghien les bains', 'ermont', 'gonesse', 'osny', 'pontoise', 'roissy', 'roissy en france',
  'saint ouen l aumone', 'sarcelles', 'taverny',
  // 77
  'bussy saint georges', 'chelles', 'chessy', 'fontainebleau', 'lieusaint', 'lognes', 'marne la vallee', 'meaux', 'melun', 'montereau',
  'noisiel', 'reau', 'savigny le temple', 'serris', 'torcy', 'villaroche',
]
const IDF_DEPARTMENTS = '75|77|78|91|92|93|94|95'

const plain = (value: string) =>
  ` ${normalize(value).replace(/[^a-z0-9()]+/g, ' ').replace(/\bst(e?)\b/g, 'saint$1').replace(/\s+/g, ' ').trim()} `
const names = (list: string[]) => new RegExp(` (?:${[...new Set(list.map((name) => plain(name).trim()))].join('|')}) `)

const IDF = {
  names: names(IDF_NAMES),
  postcode: new RegExp(`^(?:${IDF_DEPARTMENTS})`),
  department: new RegExp(String.raw`\((?:${IDF_DEPARTMENTS})\)`),
}
/** Same name, other region: "Saint-Denis, La Réunion", "Montreuil, Pas-de-Calais". */
const ELSEWHERE = / (?:la reunion|reunion|occitanie|bretagne|normandie|nouvelle aquitaine|grand est|hauts de france|pays de la loire|auvergne rhone alpes|bourgogne franche comte|centre val de loire|provence alpes cote d azur|corse|belgium|belgique|luxembourg|switzerland|suisse|canada|united states|texas) /

const isIdf = (zone: string) => / (?:ile de france|idf|region parisienne) /.test(plain(zone))

function placeInZone(place: string, zone: string) {
  const value = plain(place)
  if (!isIdf(zone)) return value.includes(plain(zone))
  // A postcode settles it: "12 rue de Paris, 59000 Lille".
  const postcodes = value.match(/ \d{5}(?= )/g)
  if (postcodes) return postcodes.some((code) => IDF.postcode.test(code.trim()))
  if (IDF.department.test(value) || / (?:ile de france|idf) /.test(value)) return true
  if (/\(\d{2,3}\)/.test(value) || ELSEWHERE.test(value)) return false
  return IDF.names.test(value.replace(/[()]/g, ' ').replace(/ +/g, ' ').replace(/ (paris) \d+ ?(?:e|er|eme|ieme)? /, ' $1 '))
}

/**
 * True, false, or undefined when the person has no preferred area. An offer in several places
 * only needs one of them. An unknown place counts as outside: it still reaches the hourly list.
 */
export function inPreferredZone(location: string, zones: string[] | undefined): boolean | undefined {
  if (!zones?.length) return undefined
  return location.split(/[;·|]/).some((place) => zones.some((zone) => placeInZone(place, zone)))
}
