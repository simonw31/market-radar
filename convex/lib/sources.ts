// Career sites covered by the connectors. `key` must match the sourceKey
// written by each connector.
export const sourceDirectory: Array<{ key: string; name: string; sector: string; url: string; unavailable?: string }> = [
  { key: 'ca-cib', name: 'Crédit Agricole CIB', sector: 'Banque & Marchés', url: 'https://jobs.ca-cib.com/offre-de-emploi/liste-offres.aspx' },
  { key: 'societe-generale', name: 'Société Générale', sector: 'Banque & Marchés', url: 'https://careers.societegenerale.com/fr/Technical/toutes-les-offres' },
  { key: 'natixis', name: 'Natixis', sector: 'Banque & Marchés', url: 'https://recrutement.bpce.fr/offres-emploi' },
  { key: 'jpmorgan', name: 'J.P. Morgan', sector: 'Banque & Marchés', url: 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/jobs' },
  { key: 'goldman-sachs', name: 'Goldman Sachs', sector: 'Banque & Marchés', url: 'https://higher.gs.com/campus' },
  { key: 'amundi', name: 'Amundi', sector: 'Asset Management', url: 'https://www.jobs.amundi.com/Pages/Offre/listeoffre.aspx' },
  { key: 'wavestone', name: 'Wavestone', sector: 'Conseil', url: 'https://careers.smartrecruiters.com/Wavestone1' },
  { key: 'sopra-steria', name: 'Sopra Steria', sector: 'Conseil & ESN', url: 'https://careers.smartrecruiters.com/SopraSteria1' },
  { key: 'devoteam', name: 'Devoteam', sector: 'Conseil & ESN', url: 'https://careers.smartrecruiters.com/devoteam' },
  { key: 'talan', name: 'Talan', sector: 'Conseil & ESN', url: 'https://careers.smartrecruiters.com/Talan' },
  { key: 'airbus', name: 'Airbus', sector: 'CAC 40 · Industrie & Tech', url: 'https://ag.wd3.myworkdayjobs.com/Airbus' },
  { key: 'sanofi', name: 'Sanofi', sector: 'CAC 40 · Santé & Tech', url: 'https://sanofi.wd3.myworkdayjobs.com/SanofiCareers' },
  { key: 'eiffage', name: 'Eiffage', sector: 'Industrie & Tech', url: 'https://eiffage.wd3.myworkdayjobs.com/Eiffage_Careers' },
  { key: 'bosch', name: 'Bosch', sector: 'Industrie & Tech', url: 'https://careers.smartrecruiters.com/BoschGroup' },
  { key: 'nvidia', name: 'NVIDIA', sector: 'Big Tech', url: 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite' },
  { key: 'salesforce', name: 'Salesforce', sector: 'Big Tech', url: 'https://salesforce.wd12.myworkdayjobs.com/External_Career_Site' },
  { key: 'adobe', name: 'Adobe', sector: 'Big Tech', url: 'https://adobe.wd5.myworkdayjobs.com/external_experienced' },
  { key: 'ubisoft', name: 'Ubisoft', sector: 'Tech', url: 'https://careers.smartrecruiters.com/Ubisoft2' },
  { key: 'bnp-paribas', name: 'BNP Paribas', sector: 'Banque & Marchés', url: 'https://group.bnpparibas/emploi-carriere/toutes-offres-emploi' },
  { key: 'capgemini', name: 'Capgemini', sector: 'Conseil & ESN', url: 'https://www.capgemini.com/fr-fr/carrieres/' },
  { key: 'accenture', name: 'Accenture', sector: 'Big 5 · Conseil', url: 'https://www.accenture.com/fr-fr/careers/jobsearch' },
  { key: 'deloitte', name: 'Deloitte', sector: 'Big 5 · Conseil', url: 'https://www.deloitte.com/fr/fr/careers.html' },
  { key: 'ey', name: 'EY', sector: 'Big 5 · Conseil', url: 'https://careers.ey.com/' },
  { key: 'kpmg', name: 'KPMG', sector: 'Big 5 · Conseil', url: 'https://emplois.kpmg.fr/' },
  { key: 'pwc', name: 'PwC', sector: 'Big 5 · Conseil', url: 'https://carrieres.pwc.fr/' },
  { key: 'google', name: 'Google', sector: 'Big Tech', url: 'https://www.google.com/about/careers/applications/jobs/results/?location=France' },
  { key: 'microsoft', name: 'Microsoft', sector: 'Big Tech', url: 'https://jobs.careers.microsoft.com/global/en/search?lc=France' },
  { key: 'amazon', name: 'Amazon / AWS', sector: 'Big Tech', url: 'https://www.amazon.jobs/fr/search?loc_query=France' },
  { key: 'orange', name: 'Orange', sector: 'CAC 40 · Tech', url: 'https://orange.jobs/site/fr-home/index.htm' },
  { key: 'thales', name: 'Thales', sector: 'CAC 40 · Tech', url: 'https://careers.thalesgroup.com/global/en' },
  { key: 'dassault-systemes', name: 'Dassault Systèmes', sector: 'CAC 40 · Tech', url: 'https://www.3ds.com/careers/jobs' },
  { key: 'schneider-electric', name: 'Schneider Electric', sector: 'CAC 40 · Tech', url: 'https://www.se.com/ww/en/about-us/careers/job-details/' },
  { key: 'totalenergies', name: 'TotalEnergies', sector: 'CAC 40 · Énergie & Tech', url: 'https://careers.totalenergies.com/' },
  { key: 'engie', name: 'ENGIE', sector: 'CAC 40 · Énergie & Tech', url: 'https://jobs.engie.com/' },
  { key: 'lvmh', name: 'LVMH', sector: 'CAC 40 · Luxe & Tech', url: 'https://www.lvmh.com/talents/our-offers' },
  { key: 'axa', name: 'AXA', sector: 'CAC 40 · Assurance', url: 'https://careers.axa.com/' },
  { key: 'air-liquide', name: 'Air Liquide', sector: 'CAC 40 · Industrie', url: 'https://airliquidehr.wd3.myworkdayjobs.com/AirLiquideExternalCareer' },
  { key: 'edenred', name: 'Edenred', sector: 'CAC 40 · Services & Fintech', url: 'https://edenpeople.wd3.myworkdayjobs.com/Edenred_Careers' },
  { key: 'michelin', name: 'Michelin', sector: 'CAC 40 · Industrie', url: 'https://michelinhr.wd3.myworkdayjobs.com/Michelin' },
  { key: 'pernod-ricard', name: 'Pernod Ricard', sector: 'CAC 40 · Consommation', url: 'https://pernodricard.wd3.myworkdayjobs.com/pernod-ricard' },
  { key: 'urw', name: 'Unibail-Rodamco-Westfield', sector: 'CAC 40 · Immobilier', url: 'https://urw.wd3.myworkdayjobs.com/urw_career_site' },
  { key: 'accor', name: 'Accor', sector: 'CAC 40 · Hôtellerie', url: 'https://careers.accor.com/' },
  { key: 'eurofins', name: 'Eurofins', sector: 'CAC 40 · Santé & Laboratoires', url: 'https://jobs.smartrecruiters.com/Eurofins' },
  { key: 'essilorluxottica', name: 'EssilorLuxottica', sector: 'CAC 40 · Santé & Optique', url: 'https://careers.essilorluxottica.com' },
  { key: 'bureau-veritas', name: 'Bureau Veritas', sector: 'CAC 40 · Services', url: 'https://careers.bureauveritas.com' },
  { key: 'bouygues-construction', name: 'Bouygues Construction', sector: 'CAC 40 · Construction', url: 'https://careers.bouygues-construction.com' },
  { key: 'bouygues-telecom', name: 'Bouygues Telecom', sector: 'CAC 40 · Télécoms', url: 'https://careers.bouyguestelecom.fr' },
  { key: 'arcelormittal', name: 'ArcelorMittal', sector: 'CAC 40 · Industrie', url: 'https://emfg.fa.em4.oraclecloud.com/hcmUI/CandidateExperience/fr/sites/CX_1001' },
  { key: 'legrand', name: 'Legrand', sector: 'CAC 40 · Industrie & Tech', url: 'https://iadugs.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/fr/sites/CX_1001' },
  { key: 'loreal', name: "L'Oréal", sector: 'CAC 40 · Consumer Tech', url: 'https://careers.loreal.com/' },
  { key: 'safran', name: 'Safran', sector: 'CAC 40 · Industrie & Tech', url: 'https://www.safran-group.com/jobs' },
  { key: 'renault', name: 'Renault Group', sector: 'CAC 40 · Mobilité & Tech', url: 'https://www.renaultgroup.com/talents/nos-offres/' },
  { key: 'stellantis', name: 'Stellantis', sector: 'CAC 40 · Mobilité & Tech', url: 'https://careers.stellantis.com/' },
  { key: 'veolia', name: 'Veolia', sector: 'CAC 40 · Environnement & Tech', url: 'https://jobs.veolia.com/' },
  { key: 'vinci', name: 'VINCI', sector: 'CAC 40 · Industrie & Tech', url: 'https://jobs.vinci.com/' },
  { key: 'publicis', name: 'Publicis Groupe', sector: 'CAC 40 · Digital', url: 'https://careers.publicisgroupe.com/' },
]

export const sourceNames: Record<string, string> = Object.fromEntries(sourceDirectory.map((source) => [source.key, source.name]))

/** Also names what is not a career site. */
export const sourceLabel = (key: string) => sourceNames[key] ?? (key === 'linkedin' ? 'LinkedIn' : key)

const brand = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

/** "VINCI · Axians CC Lille" rather than an unknown subsidiary name alone. */
export function displayCompany(job: { company: string; sourceKey: string }) {
  const source = sourceNames[job.sourceKey]
  if (!source) return job.company
  return brand(job.company).includes(brand(source.split(/[ /·]/)[0] ?? source)) ? job.company : `${source} · ${job.company}`
}

const FINANCE_SECTORS = /banque|asset management|assurance/i
const financeSources = new Set(sourceDirectory.filter((source) => FINANCE_SECTORS.test(source.sector)).map((source) => source.key))
/** Offers of LinkedIn only say the name of the company. */
const FINANCE_NAMES =
  /\b(?:banques?|bank(?:ing)?|assurances?|insurance|asset management|bnp|bpce|natixis|societe generale|credit (?:agricole|mutuel|lyonnais)|caisse d.epargne|lcl|hsbc|amundi|goldman sachs|j\.?p\.? ?morgan\w*|morgan stanley|lazard|rothschild|barclays|axa|allianz|generali|groupama|maif|macif|matmut|covea|cnp|scor)\b/

export function isFinanceEmployer({ sourceKey, company }: { sourceKey: string; company: string }) {
  return sourceNames[sourceKey] ? financeSources.has(sourceKey) : FINANCE_NAMES.test(brand(company))
}

/** Finance and consulting: read more often, and first at equal priority. */
const PREFERRED_SECTORS = /banque|asset management|conseil|assurance/i
export const preferredSources = sourceDirectory.filter((source) => PREFERRED_SECTORS.test(source.sector)).map((source) => source.key)
