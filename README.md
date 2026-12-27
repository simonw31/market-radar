<div align="center">

# Market Radar

**Ta veille emploi et tes candidatures, sur ta propre machine.**

Market Radar surveille les sites carrière de 56 grandes entreprises, classe les offres selon ton profil,
prépare un CV et une lettre adaptés avec une IA locale, remplit les formulaires des portails de recrutement
et suit les réponses dans ta boîte mail. Rien ne sort de ton serveur. Rien n'est envoyé sans ton clic.

[Page de présentation](https://simonw31.github.io/market-radar/) · [Visite guidée](#visite-guidée) · [Installer](#installer) · [Guide pour agent IA](READMELLM.md) · [Licence MIT](LICENSE)

<br>

<img src="docs/screenshots/radar.png" alt="Le radar : offres classées par score pour le profil Camille · Data & IT" width="900">

<sub>Captures faites sur une installation de démonstration : profils et CV fictifs, offres réelles et publiques.</sub>

</div>

---

## Ce que ça fait

| | |
|---|---|
| **Radar** | Collecte les offres de stage, d'alternance et de CDI sur 56 sites carrière (banques, conseil, industrie, tech). Chaque offre reçoit un score sur 100 et une priorité P1/P2/P3. Les offres publiées depuis moins de 24 h portent le tag « Vient de sortir ». |
| **Profils** | Plusieurs profils par installation (par exemple toi et ta colocataire) : contrats visés, mots-clés, expérience maximale, entreprises, poids du score. Chaque profil a son propre radar et son rapport. |
| **Alertes** | Banques, gestion d'actifs, conseil et assurance relus toutes les 30 minutes en journée, le reste toutes les 3 heures. Une offre nouvelle, pertinente et compatible avec tes dates arrive sur ton téléphone (ntfy, facultatif). |
| **Rapports** | Un email quotidien ou hebdomadaire avec les nouvelles offres pertinentes. Facultatif. |
| **Candidatures** | Ton CV maître (importé depuis un PDF puis vérifié par toi) sert de base. Pour chaque offre, l'IA locale choisit les expériences et les compétences à mettre en avant et écrit une accroche. Le CV et la lettre sont assemblés à partir de gabarits et rendus en PDF avec Typst, en 70 à 90 secondes. |
| **Extension Chrome** | Sur Workday, Talentsoft, SmartRecruiters et en mode générique sur Taleo, SuccessFactors, TalentLink, iCIMS ou Avature : connexion, remplissage, CV et lettre joints. Elle s'arrête toujours avant le bouton « Envoyer ». |
| **Suivi** | Un tableau de toutes tes candidatures (envoyée, test, entretien, offre, refus) avec relances et export CSV. Un lecteur de boîte mail en lecture seule met les statuts à jour quand un recruteur répond. |
| **Barre des tâches** | Collectes, générations et envois en cours apparaissent en bas à droite avec leur progression. |

## Visite guidée

### Le radar et la fiche d'une offre
Toutes les offres actives, classées par score pour le profil choisi. La fiche montre le détail du score, les mots-clés qui correspondent, les compétences détectées et la description complète, avec « Préparer la candidature ».

<img src="docs/screenshots/offre.png" alt="Fiche d'une offre ouverte depuis le radar" width="900">

### Une candidature préparée en local
L'IA locale repère les missions de l'offre, choisit les paragraphes de ta bibliothèque et les lignes de ton CV à mettre en avant. La date de début et la durée sont lues dans l'annonce, ou signalées quand elles manquent.

<img src="docs/screenshots/candidature.png" alt="Candidature préparée : choix de l'IA, calendrier, boutons" width="900">

La lettre reste modifiable paragraphe par paragraphe avant de régénérer les PDF.

<img src="docs/screenshots/lettre.png" alt="Éditeur de la lettre de motivation" width="900">

### Les PDF générés
Un CV sobre au format finance et une lettre en trois temps (vous, moi, nous), rendus avec Typst et nommés pour le poste.

<p align="center">
  <img src="docs/screenshots/pdf-cv.png" alt="CV généré" width="440">
  <img src="docs/screenshots/pdf-lettre.png" alt="Lettre générée" width="440">
</p>

### Le suivi
Toutes les candidatures envoyées, leurs statuts, les relances et l'export pour Excel. Les réponses des recruteurs mettent les statuts à jour toutes seules.

<img src="docs/screenshots/suivi.png" alt="Tableau de suivi des candidatures" width="900">

### Les profils
Chaque personne a ses critères, son rapport et son CV maître, vérifié une fois puis réutilisé pour toutes les candidatures.

<img src="docs/screenshots/profils.png" alt="Réglages d'un profil" width="900">

<img src="docs/screenshots/cv.png" alt="CV validé, bibliothèque de lettre et critères de recherche" width="900">

### La collecte
Le worker visite les sites carrière, normalise et score les offres en direct, source par source.

<img src="docs/screenshots/collecte.png" alt="Suivi en direct de la collecte" width="900">

### Le workflow
Le parcours d'une candidature, de l'annonce à la relance, avec les étapes qui demandent ta validation.

<img src="docs/screenshots/workflow.png" alt="Workflow de candidature" width="900">

### En mode sombre

<img src="docs/screenshots/radar-sombre.png" alt="Le radar en mode sombre pour un profil Front Office CDI" width="900">

## Garde-fous

- **100 % local.** La base (Convex), l'IA (Ollama, modèle `qwen3.5:4b`) et le rendu des PDF tournent sur ta machine. Aucune clé d'API, aucun service payant.
- **Aucune candidature automatique.** Un email de candidature part seulement après validation et confirmation explicites, avec au plus 10 envois par 24 h. L'extension remplit, tu cliques « Envoyer ».
- **Mots de passe.** L'extension n'en stocke aucun : la connexion automatique utilise le gestionnaire de mots de passe de Chrome ou 1Password.
- **Boîte mail en lecture seule.** Rien n'est lu comme « lu », déplacé ou supprimé. Seule écriture possible : déposer un brouillon que tu as demandé, jamais envoyé. Seuls les emails de recruteurs sont gardés (objet et extrait).
- **Pas de comptes utilisateurs.** L'application fait confiance à quiconque peut l'atteindre. Ne l'expose jamais telle quelle sur Internet (voir [Sur un VPS](#sur-un-vps)).

## Architecture

```mermaid
flowchart LR
  subgraph Navigateur
    A[Application web]
    X[Extension Chrome]
  end
  subgraph Serveur["Ton serveur (Docker)"]
    W[web :3100<br/>TanStack Start]
    C[(Convex :3210<br/>base + fichiers)]
    K[worker<br/>collecte, IA, PDF, emails]
    O[Ollama<br/>qwen3.5:4b]
  end
  S[Sites carrière<br/>lecture seule]
  M[SMTP / IMAP<br/>facultatif]
  P[Portails de recrutement]

  A <--> W
  A <--> C
  X <--> C
  X --> P
  K <--> C
  K --> O
  K --> S
  K <--> M
```

| Service | Rôle | Port |
|---|---|---|
| `web` | Interface (TanStack Start, React 19, shadcn/ui, Tailwind 4) | 3100 |
| `backend` | Convex auto-hébergé : base de données temps réel et stockage des PDF | 3210 |
| `dashboard` | Tableau d'administration Convex (clé admin requise) | 6791 |
| `worker` | Planificateur (cron), collecteurs, IA, rendu Typst, SMTP, IMAP | aucun |
| `ollama` | Modèle de langue local, accessible seulement depuis la machine | 11434 (127.0.0.1) |

## Installer

### Prérequis

| | Minimum | Confortable |
|---|---|---|
| Processeur | 4 cœurs x86_64 (arm64 prévu, pas encore testé) | 8 cœurs |
| Mémoire | 8 Go | 16 Go |
| Disque | 15 Go libres | 30 Go |
| Logiciels | Docker Engine 24+ avec Docker Compose v2, git | |

Testé sur un serveur Ubuntu à la maison (CasaOS, 12 cœurs, 16 Go). Tout VPS Linux avec Docker convient. Pas besoin de GPU : l'IA est plus lente sans, mais elle fonctionne.

### En une commande

```bash
git clone https://github.com/simonw31/market-radar.git
cd market-radar
./install.sh
```

Le script vérifie Docker, crée `.env` à partir de `env.example`, génère le secret Convex, télécharge le modèle (environ 3 Go), construit les images, déploie les fonctions et démarre tout. Il peut être relancé sans risque : il garde ta configuration, tes données et le modèle.

Sans question (pour un script ou un agent IA) :

```bash
./install.sh --host 192.168.1.10 --bind 0.0.0.0 --yes
```

| Option | Rôle | Défaut |
|---|---|---|
| `--host` | Adresse que ton navigateur utilise pour joindre la machine (IP locale, IP Tailscale, nom DNS) | détectée |
| `--bind` | Qui peut atteindre les ports : `0.0.0.0` (tout le réseau), `127.0.0.1` (la machine seule) ou une IP Tailscale | `0.0.0.0` |
| `--model` | Modèle Ollama | `qwen3.5:4b` |
| `--yes` | Ne pose aucune question | |

### Premiers pas

1. Ouvre `http://<ton-serveur>:3100` → onglet **Profils** : crée ton profil (contrats, mots-clés, email).
2. Dans **Candidature**, importe ton CV en PDF. L'IA locale le structure en 3 minutes environ, puis tu le relis et le valides.
3. Onglet **Collecte** → **Lancer une collecte**. Les offres arrivent dans **Radar**.
4. Sur une offre, **Préparer la candidature**, relis, valide, puis **Postuler sur le site**.

### Extension Chrome

1. `chrome://extensions` → active le **Mode développeur**.
2. **Charger l'extension non empaquetée** → choisis le dossier `extension/`.
3. Clique sur l'icône Market Radar → **Réglages** : adresse du serveur (`http://<ton-serveur>:3210`) et de l'application (`http://<ton-serveur>:3100`), puis **Enregistrer**. Chrome demande l'accès à ces deux adresses seulement.

### Sur un VPS

L'application n'a pas de comptes : quiconque atteint les ports voit tes CV et tes candidatures. Deux façons sûres de l'utiliser à distance :

**Tailscale (recommandé).** Installe [Tailscale](https://tailscale.com/download) sur le VPS et sur ton ordinateur, puis :

```bash
./install.sh --host "$(tailscale ip -4)" --bind "$(tailscale ip -4)" --yes
```

Les ports n'écoutent que sur le réseau privé Tailscale. Rien n'est ouvert sur Internet.

**Tunnel SSH.** Installe avec `--host localhost --bind 127.0.0.1`, puis depuis ton ordinateur :

```bash
ssh -N -L 3100:127.0.0.1:3100 -L 3210:127.0.0.1:3210 utilisateur@ton-vps
```

et ouvre `http://localhost:3100`.

Dans les deux cas, garde le pare-feu du VPS fermé sur 3100, 3210, 3211 et 6791.

### Emails (facultatif)

Dans `.env` :

- **Rapports** : `REPORT_EMAIL_ENABLED=true`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` (avec Gmail, un [mot de passe d'application](https://myaccount.google.com/apppasswords)), `REPORT_EMAIL_FROM`.
- **Suivi des réponses** : rien à ajouter avec Gmail, le lecteur IMAP réutilise le compte SMTP. Sinon `IMAP_HOST`, `IMAP_USER`, `IMAP_PASS`.
- **Candidatures par email** : l'adresse d'envoi doit être celle du profil qui postule, sinon l'envoi est refusé.

Puis `docker compose up -d worker`.

### Alertes et disponibilités (facultatif)

Les alertes démarrent quand un profil a des **disponibilités** : pour chaque contrat, une date de début et une date de fin (`endDate`) ou une durée (`months`). Chaque offre est alors classée d'après son titre et sa description : elle colle, elle est à vérifier (date ou durée non précisée), ou elle ne colle pas.

Les commandes d'administration passent par la clé de la base, sans l'afficher :

```bash
./ops/run.sh settings:setAvailabilities '{"profileId":"<id du profil>","availabilities":[{"contract":"Stage","startDate":"2027-06-01","endDate":"2027-08-31"},{"contract":"Alternance","startDate":"2027-09-01","months":12}],"zones":["Île-de-France"]}'
```

`zones` est facultatif : hors de ces zones, une offre reste à trier mais ne sonne jamais seule. Pour un stage court, un titre « fin d'études », « PFE », « césure », « pré-embauche » ou « 6 mois » écarte l'offre, sauf si le texte accepte trois mois ou une durée négociable.

L'activation envoie un seul résumé des offres déjà connues, puis :

- une offre dont le score atteint 75 alerte tout de suite dans une zone préférée, une fois par heure ailleurs ; en dessous, elle est seulement à trier ;
- une offre hors dates alerte aussi à partir de 85, en le disant ;
- de 22 h à 7 h, tout attend 7 h (seuils et heures : `pipeline:saveAlertSettings`) ;
- une source qui revient après plus de 48 h de silence donne un seul résumé ;
- une source muette depuis 24 h est signalée une fois par jour.

**Téléphone** : `NTFY_URL` et `NTFY_TOPIC` dans `.env`, puis `docker compose up -d worker`. Le sujet ntfy sert de mot de passe : choisis un nom long et aléatoire. Les notifications ne contiennent que des informations publiques des annonces.

`PHONE_BASE_URL` est l'adresse par laquelle le téléphone atteint le port 3100, chez toi comme dehors (celle de Tailscale, par exemple). Un appui sur l'alerte d'une offre ouvre alors sa fiche, `/m/<jeton>` : la garder, l'écarter, ou demander au Mac de préparer le CV et la lettre. Le bouton « Annonce » de l'alerte ouvre toujours l'annonce d'origine, même si le serveur est injoignable. Le lien vaut 30 jours, pour une seule offre, et la base n'en garde que l'empreinte. Sans cette variable, l'appui ouvre l'annonce.

**Relecture par Claude** : le Mac vient chercher les offres bien notées (`pipeline:reviewQueue`), Claude les lit et rend une note et une phrase (`pipeline:saveReviews`). Cette note remplace alors celle des règles dans la liste, les priorités et les alertes. Une offre que Claude descend reste dans la liste, plus bas. Quand le Mac est allumé, une alerte attend cet avis trois minutes au plus. Le serveur n'appelle jamais Claude. 120 relectures par jour au plus ; `reviewEnabled` dans `pipeline:saveAlertSettings` coupe la relecture. Les deux notes ne se comparent pas, donc chacune a son seuil d'alerte : `minScore` pour les offres relues, `unreviewedMinScore` pour les autres (75 au départ). Une offre restée silencieuse sonne si Claude la remonte plus tard. Baisser un seuil ne fait sonner aucune offre déjà connue.

**Critères d'un profil** : `./ops/run.sh settings:setCriteria '{"profileId":"<id du profil>","weights":{"tech":40,"market":40,"fit":20},"targetKeywords":["data"]}'` change les poids, les mots-clés ou les mots exclus sans toucher au reste. Les offres connues sont reclassées sans alerte.

Le Mac n'est jamais ouvert au réseau : son compagnon appelle `pipeline:macSync` toutes les 30 secondes et rend compte par `pipeline:updatePreparation`.

**Alertes emploi reçues par mail** : si le lecteur de boîte mail est actif, les offres des alertes LinkedIn et des alertes des sites Workday suivis (Airbus, Deloitte, Renault, Michelin, Air Liquide, Edenred, Pernod Ricard, Unibail-Rodamco-Westfield) rejoignent le même tri. Tout est lu dans le mail, en lecture seule : aucune page LinkedIn n'est ouverte. Une offre déjà vue sur le site de l'entreprise n'est pas comptée deux fois. Sans description, l'offre est jugée sur son titre, qui doit dire « stage » ou « alternance » ; elle alerte à partir de 60 % du seuil des offres pas relues (45 pour 75), seulement dans le groupe horaire et jamais hors dates. `OFFER_MAILS_ENABLED=false` désactive cette lecture. Pour ajouter un expéditeur : `alertSenders` dans `scripts/offer-mails.ts`.

**Source fermée ou bloquée** : la déclarer évite les alertes de panne. Elle reste interrogée environ deux fois par jour, et la déclaration tombe d'elle-même dès qu'elle rend de nouveau des offres.

```bash
./ops/run.sh sources:declare '{"keys":["ca-cib","amundi"],"status":"suspendue","until":"2027-01-05"}'
./ops/run.sh sources:declare '{"keys":["airbus"],"status":"bloquee","note":"Contrôle anti-robot"}'
./ops/run.sh sources:declare '{"keys":["airbus"],"status":"ok"}'
```

**Rythme** : `PRIORITY_SOURCES`, `PRIORITY_INTERVAL_MIN` et `OTHER_INTERVAL_MIN`. Les sources prioritaires ont leurs deux places réservées, les autres passent une par une : une source lente ne les retarde pas. `FAST_COLLECT_ENABLED=false` ne garde que la collecte quotidienne.

### Brouillons (facultatif)

Le compagnon sur le Mac peut faire déposer un mail prêt à relire, avec ses PDF, dans le dossier des brouillons de la messagerie (`pipeline:createDraft`). Il passe par le même compte IMAP que le suivi des réponses, sur une connexion séparée. Rien n'est jamais envoyé par ce chemin. Le texte et les PDF sont effacés du serveur une fois le brouillon déposé, ou au bout de 7 jours.

## Exploitation

| Action | Commande |
|---|---|
| Mettre à jour (code, fonctions, application) | `./ops/update.sh` |
| Sauvegarder toute la base, PDF compris | `./ops/backup.sh` → `backups/` |
| Voir les journaux | `docker compose logs -f worker` |
| Lancer une fonction d'administration | `./ops/run.sh <module:fonction> '<arguments JSON>'` |
| État des services | `docker compose ps` |
| Clé admin du tableau Convex | `docker exec market-radar-convex /convex/generate_admin_key.sh` |

> `docker compose down -v` supprime la base et le modèle. Ne l'utilise que pour tout effacer.

`./ops/update.sh` refuse de redémarrer pendant une collecte ou une génération en cours (`--force` pour passer outre).

## Développer

```bash
npm install
npx convex dev            # ou un backend Convex auto-hébergé : voir CONVEX_SELF_HOSTED_URL
VITE_CONVEX_URL=http://localhost:3210 npm run dev
npm run worker            # collecte, IA et PDF (Ollama et Typst requis)
```

| Dossier | Contenu |
|---|---|
| `src/` | Interface : vues Radar, Candidatures, Suivi, Profils, Collecte, Workflow |
| `convex/` | Schéma, requêtes et mutations. `convex/lib/` : score, profils, lettre, calendrier, rapport |
| `scripts/` | Worker, collecteurs (`scrape-*.ts`), IA, rendu PDF, SMTP, IMAP |
| `templates/` | Gabarits Typst du CV et de la lettre |
| `extension/` | Extension Chrome (Manifest V3, JavaScript sans build) |
| `ops/` | Mise à jour, sauvegarde, administration |
| `tests/` | Tests (`npm test`), sur une base simulée |

Ajouter une entreprise : un collecteur dans `scripts/scrape-<nom>.ts` (beaucoup réutilisent `scrape-workday.ts`, `scrape-smartrecruiters.ts` ou `scrape-successfactors.ts`), puis une entrée dans `convex/lib/sources.ts`.

Vérifications : `npm test && npx tsc --noEmit -p . && npx tsc --noEmit -p convex && npx biome check src`.

## Limites connues

- Les portails changent souvent : un adaptateur peut casser. Le bouton **Diagnostic** de l'extension copie la structure du formulaire (sans aucune valeur personnelle) pour corriger.
- L'interface et les textes générés sont en français.
- Les collecteurs lisent des pages publiques à un rythme modéré. Respecte les conditions d'utilisation des sites.

## Licence

[MIT](LICENSE)
