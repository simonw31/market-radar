import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { availabilityMonths, classifyFit, computeSchedule, readTerms, type Availability, type Fit } from '../convex/lib/schedule'
import { inPreferredZone } from '../convex/lib/zones'

const PUBLISHED = Date.UTC(2026, 11, 27)
const availabilities: Availability[] = [
  { contract: 'Stage', startDate: '2027-06-01', endDate: '2027-08-31' },
  { contract: 'Alternance', startDate: '2027-09-01', months: 12 },
]

function check(contract: string, title: string, text: string) {
  const terms = readTerms(title, text, PUBLISHED)
  return { terms, ...classifyFit(terms, [contract], availabilities) }
}

// [contract, title, description, expected fit, expected start label, expected duration label]
const offers: Array<[string, string, string, Fit, string | null, string | null]> = [
  // --- Fits
  ['Stage', 'Stage Data Analyst F/H', 'Stage de 3 mois à pourvoir à partir de juin 2027.', 'colle', 'juin 2027', '3 mois'],
  ['Stage', 'Stage - 3 mois - Assistant chef de projet SI', 'Début : 01/06/2027.', 'colle', '1er juin 2027', '3 mois'],
  ['Stage', 'Stage PMO', 'Du 1er juin 2027 au 31 août 2027, au sein de la DSI.', 'colle', '1er juin 2027', '3 mois'],
  ['Stage', '2027 Summer Analyst, Technology', 'A 12-week internship in Paris.', 'colle', 'été 2027', '12 semaines'],
  ['Stage', 'Business Analyst Intern', 'Start date: June 2027. Duration: 3 months.', 'colle', 'juin 2027', '3 mois'],
  ['Stage', 'Stage été 2027 - Data', 'Durée du stage : trois mois', 'colle', 'été 2027', '3 mois'],
  ['Alternance', 'Alternance - Chef de projet IT', 'Contrat de 12 mois, rentrée de septembre 2027.', 'colle', 'rentrée 2027', '12 mois'],
  ['Alternance', 'Alternance Data - Septembre 2027 (H/F)', 'Durée : 1 an.', 'colle', 'septembre 2027', '12 mois'],
  ['Alternance', 'Apprentice Data Analyst', 'A twelve-month apprenticeship starting in September 2027.', 'colle', 'septembre 2027', '12 mois'],
  // --- To check: something is missing or open to discussion
  ['Stage', 'Stage Data Engineer', 'Vous rejoignez une équipe de 5 personnes.', 'a_verifier', null, null],
  ['Stage', 'Stage Data Steward', 'Durée du stage : 3 mois.', 'a_verifier', null, '3 mois'],
  ['Stage', 'Stage développeur', 'Début du stage : juin 2027.', 'a_verifier', 'juin 2027', null],
  ['Stage', 'Stage IA', 'Stage de 3 à 6 mois à partir de juin 2027.', 'a_verifier', 'juin 2027', '3 à 6 mois'],
  ['Stage', 'Data Technician Intern', 'You should be available for 3-6 months, full time.', 'a_verifier', null, '3 à 6 mois'],
  ['Stage', 'Stage contrôle de gestion', 'Durée : 3 mois. Date de début flexible.', 'a_verifier', null, '3 mois'],
  ['Stage', 'Stage risques', 'Stage de 6 mois (durée négociable) en juin 2027.', 'a_verifier', 'juin 2027', '6 mois'],
  ['Stage', 'Stage informatique', 'Démarrage possible à partir de mai ou juin, stage entre 4 et 6 mois.', 'a_verifier', 'mai 2027 à juin 2027', '4 à 6 mois'],
  ['Stage', 'Stage SI', 'Début : dès que possible. Durée : 3 mois.', 'a_verifier', 'dès que possible', '3 mois'],
  ['Stage', 'Stage marchés', 'Stage de 3 mois à pourvoir en juillet 2027.', 'a_verifier', 'juillet 2027', '3 mois'],
  ['Alternance', "Alternance - Audit des systèmes d'information", 'Alternance de 12 à 24 mois. Date de début prévue :rentrée scolaire de septembre', 'a_verifier', 'rentrée 2027', '12 à 24 mois'],
  ['Alternance', 'Alternance PMO', 'Début en octobre 2027, contrat de 12 mois.', 'a_verifier', 'octobre 2027', '12 mois'],
  // --- Another period
  ['Stage', 'Stage - 6 mois - Data Analyst F/H', "Stage de 6 mois à partir de janvier 2027.", 'ne_colle_pas', 'janvier 2027', '6 mois'],
  ['Stage', 'Stage Développeur', 'Stage de 6 mois dès février 2027.', 'ne_colle_pas', 'février 2027', '6 mois'],
  ['Stage', "Stage de fin d'études", "Stage de fin d'études de 6 mois qui commence entre janvier et mars 2027.", 'ne_colle_pas', 'janvier 2027 à mars 2027', '6 mois'],
  ['Stage', 'Stage consultant', 'Durée du stage : 6 mois.Et si c’était vous ?', 'ne_colle_pas', null, '6 mois'],
  ['Stage', 'Stage conseil', 'Votre stage, c’est six mois de vrai travail. Durée : 6 moisContexte', 'ne_colle_pas', null, '6 mois'],
  ['Stage', 'Off-Cycle Internship', '6-month internship starting January 2027.', 'ne_colle_pas', 'janvier 2027', '6 mois'],
  ['Stage', 'Stage - Data Scientist - Mars 2027', 'Rejoignez-nous.', 'ne_colle_pas', 'mars 2027', null],
  ['Stage', 'Stage cybersécurité', 'à pourvoir pour une durée de 6 mois à partir de février / mars 2027.', 'ne_colle_pas', 'février 2027 à mars 2027', '6 mois'],
  ['Alternance', 'Alternance ingénieur logiciel', 'Contrat de 24 mois à compter de septembre 2027.', 'ne_colle_pas', 'septembre 2027', '24 mois'],
  ['Alternance', 'Alternance RH', 'Vous recherchez une alternance à partir de septembre 2026.', 'ne_colle_pas', 'septembre 2026', null],
]

describe('compatibilité des dates', () => {
  for (const [contract, title, text, fit, start, duration] of offers) {
    it(`${fit} : ${title} / ${text.slice(0, 50)}`, () => {
      const result = check(contract, title, text)
      assert.equal(result.terms.start?.label ?? (result.terms.asap ? 'dès que possible' : null), start)
      assert.equal(result.terms.duration?.label ?? null, duration)
      assert.equal(result.fit, fit, result.reason)
      assert.ok(result.reason)
    })
  }

  it('ignore les nombres et les mois qui parlent d’autre chose', () => {
    for (const text of [
      'Une première expérience de 6 mois est appréciée.',
      'Fort de 55 ans d’expérience, le Groupe recrute.',
      'Un accueil dédié pour les stages supérieurs à 3 mois.',
      'Équipe renforcée depuis septembre 2026.',
      'Graduation date between December 2027 and June 2028.',
      'What you may build. Marché en croissance.',
      'Extension du télétravail après 6 mois de présence.',
      'Publiée le 12/12/2026. Date limite : 15 janvier 2027.',
      'Site : 13 avenue du Maréchal Juin, Meudon.',
    ]) {
      const terms = readTerms('Stage Data', text, PUBLISHED)
      assert.deepEqual(terms, {}, text)
    }
  })

  it('retient la période qui convient quand l’offre vise les deux contrats', () => {
    const terms = readTerms('Stage ou alternance Data', 'Contrat de 12 mois à partir de septembre 2027', PUBLISHED)
    assert.equal(classifyFit(terms, ['Stage', 'Alternance'], availabilities).fit, 'colle')
  })

  it('ne tranche pas sans disponibilité pour ce contrat', () => {
    assert.equal(classifyFit({}, ['VIE'], availabilities).fit, 'a_verifier')
  })

  it('compte les mois d’une période fermée', () => {
    assert.equal(availabilityMonths(availabilities[0] as Availability), 3)
  })

  it('laisse inchangé le calendrier des candidatures', () => {
    const schedule = computeSchedule('Stage de 3 à 6 mois à partir de juin 2027', 'Stage', {}, new Date(PUBLISHED))
    assert.equal(schedule.duration, '6')
    assert.equal(schedule.startLabel, 'juin 2027')
  })
})

describe('stages longs et stages d’été', () => {
  const stay = [{ contract: 'Stage', startDate: '2027-06-01', endDate: '2027-08-31' }]
  const fit = (title: string, text = '') => classifyFit(readTerms(title, text, Date.UTC(2026, 11, 20)), ['Stage'], stay)

  it('écarte les stages de fin d’études, sauf si le texte accepte trois mois', () => {
    for (const title of ['Stage de fin d’études – Data (H/F)', 'Stage PFE IA', 'Data Analyst - 2 stages en pré-embauche', 'Stage ou césure - Finance', 'Stage - 6 mois - Data Analyst', 'Stage fin d’étude AI']) {
      assert.equal(fit(title).fit, 'ne_colle_pas', title)
      assert.equal(fit(title, 'Stage de 3 à 6 mois selon ton profil.').fit, 'a_verifier', title)
      assert.equal(fit(title, 'Durée du stage négociable.').fit, 'a_verifier', title)
    }
  })
  it('reconnaît un stage d’été', () => {
    for (const title of ['Summer Internship - Markets', 'Stage d’été - Data', 'Stage IT juin à août', 'Summer Analyst 2027']) assert.equal(fit(title).fit, 'colle', title)
    assert.equal(fit('Summer Analyst 2026').fit, 'ne_colle_pas')
  })
  it('signale un stage de fin d’études annoncé seulement dans le texte', () => {
    assert.deepEqual(fit('Stage Data', 'Vous cherchez un stage de fin d’études.'), { fit: 'a_verifier', reason: 'Date de début non précisée, stage de fin d’études, durée non précisée' })
  })
  it('lit « à partir d’avril »', () => assert.equal(readTerms('Stage', 'Stage de 6 mois à partir d’avril 2027.', Date.UTC(2026, 11, 20)).start?.label, 'avril 2027'))
  it('ignore la date d’un texte de loi', () => {
    assert.equal(readTerms('Stage', 'Habilitation, conformément aux dispositions du 09 août 2021.', Date.UTC(2026, 11, 20)).start, undefined)
  })
})

describe('zones préférées', () => {
  const idf = (place: string) => inPreferredZone(place, ['Île-de-France'])
  it('reconnaît l’Île-de-France quelle que soit l’écriture', () => {
    for (const place of ['Paris, IDF', 'Ile de France, ', 'Fontenay-Sous-Bois, France', 'PARIS 9e', 'Paris 9e Arrondissement, France', 'CHÂTILLON,FRANCE', '13 AVENUE DU MARECHAL JUIN, MEUDON, France, 92360', 'Europe, France, Ile de France, ESSONNE (91)', 'Puteaux (92), France', 'Lyon, Issy-les-Moulineaux', 'GRENOBLE, France; Nanterre, France', '45 Rue Jean Pierre Timbaud, 78300 Poissy, France', 'La Défense', 'Paris Area'])
      assert.equal(idf(place), true, place)
  })
  it('laisse le reste dehors', () => {
    for (const place of ['Cholet, France', 'Wasquehal (59), France', '12 rue de Paris, 59000 Lille', 'Saint-Denis, La Réunion', 'France', '']) assert.equal(idf(place), false, place)
    assert.equal(inPreferredZone('Cholet', undefined), undefined)
    assert.equal(inPreferredZone('Lyon, France', ['Lyon']), true)
  })
})
