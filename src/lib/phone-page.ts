import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { ageLabel, webUrl } from "../../convex/lib/alertText";
import type { Timeline } from "../../convex/lib/timeline";

// The page a phone alert opens: plain HTML and very little script, so that it opens at once on
// a slow connection. It works without script too. Sizes: drawn for a 393 px wide screen.

export type PhoneOffer = NonNullable<
	FunctionReturnType<typeof api.pipeline.phoneOffer>
>;

/** What the last tap did, kept in the address after the redirect. */
const NOTICES: Record<string, string> = {
	garde: "Gardée : elle sera en haut de la liste sur le Mac",
	ecarte: "Écartée",
	nouveau: "Remise dans les offres à trier",
	annuler: "Préparation annulée",
	mac: "Ton Mac vient de se fermer : à préparer plus tard",
	limite: "20 préparations aujourd’hui : la suite demain",
	echec: "Rien n’a changé : réessaie dans un instant",
};
export const isNotice = (value: string) => Object.hasOwn(NOTICES, value);

const ENTITIES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
const esc = (value: string) =>
	value.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);
const capital = (value: string) =>
	value.charAt(0).toUpperCase() + value.slice(1);

const CSS = `
:root{--ink:#1c1b19;--ink2:#55524b;--ink3:#6f6b63;--line:#e4e1d9;--line2:#cfcabf;--pn:#faf9f6;--acc:#1f3864;--ok:#2e6a3c;--ok-soft:#e8f1ea;--warn:#8f5f06;--warn-soft:#fbf3e1;--err:#a5352b;--err-soft:#fbeceb;--mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,monospace;color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--pn);color:var(--ink);font:17px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{min-height:100vh;min-height:100dvh;max-width:560px;margin:0 auto;display:flex;flex-direction:column}
.b{flex:1;padding:calc(16px + env(safe-area-inset-top)) 21px 24px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 6px;font-size:16px}
.top b{color:var(--acc);font-weight:700}
.top a{color:var(--acc);font-weight:500;text-decoration:none;padding:11px 8px;margin:-6px -8px -6px 0;white-space:nowrap}
h1{font-size:25px;line-height:1.22;margin:0 0 4px;font-weight:650;letter-spacing:-.01em;text-wrap:balance;overflow-wrap:anywhere}
.co{margin:0 0 14px;color:var(--ink2);overflow-wrap:anywhere}
.scs{display:flex;align-items:center;gap:13px;margin:0 0 9px}
.big{font:600 29px/1 var(--mono)}
.big.kw{font-weight:400;color:#77736a}
.rev{margin:0 0 14px}
.rev b{display:block;font-size:14.5px;font-weight:600;color:var(--ink2);margin-bottom:1px}
.rev p{margin:0;line-height:1.42;text-wrap:pretty;overflow-wrap:anywhere}
.rev small{display:block;font-size:15.5px;color:var(--ink2);margin-top:3px}
.norev{margin:0 0 14px;font-size:15.5px;color:var(--ink2)}
.cit{border:1px solid var(--line);border-radius:4px;background:#fff;font-size:16px;padding:11px 13px;display:grid;gap:8px}
.cit div{display:grid;grid-template-columns:66px 1fr}
.cit b{font-weight:500;color:var(--ink2)}
.cit q{quotes:"«\\00a0" "\\00a0»";font-weight:600;overflow-wrap:anywhere}
.cit .colle{color:var(--ok)}.cit .a_verifier{color:var(--warn)}.cit .ne_colle_pas{color:var(--err)}
.tag{font-size:14px;border:1px solid var(--line2);border-radius:4px;padding:0 6px;line-height:22px;white-space:nowrap;color:var(--ink3)}
.tag.colle{color:var(--ok);border-color:#b9d3bf;background:var(--ok-soft)}
.tag.a_verifier{color:var(--warn);border-color:#e2c58a;background:var(--warn-soft)}
.tag.ne_colle_pas{color:var(--err);border-color:#e6b7b2;background:var(--err-soft)}
.fr{border:1px solid var(--line);border-radius:5px;background:#fff;padding:0 13px 12px 0;font-size:15px}
.fr-ax{display:flex;margin-left:82px;height:29px;align-items:center;color:var(--ink3);font-size:13.5px}
.fr-ax span{min-width:0;padding-left:4px;white-space:nowrap;overflow:hidden}
.fr-ax i{font-style:normal}
@media (max-width:359px){.fr-ax i{display:none}}
.fr-r{display:flex;align-items:center;height:32px}
.fr-r>b{width:82px;flex:none;padding-left:13px;font-weight:500;color:var(--ink2)}
.fr-t{position:relative;flex:1;height:100%;overflow:hidden;background-image:linear-gradient(90deg,var(--line) 1px,transparent 1px);background-size:calc(100% / var(--n)) 100%}
.fr-t span{position:absolute;top:5px;height:22px;border-radius:3px;font-size:13.5px;line-height:22px;padding:0 7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--acc);color:#fff}
.fr-t .colle{background:#cfe2d4;color:var(--ok);font-weight:600}
.fr-t .ne_colle_pas{background:repeating-linear-gradient(135deg,#f3d5d1 0 5px,#f9e6e3 5px 10px);color:var(--err);font-weight:600}
.fr-t .a_verifier{background:var(--warn-soft);border:1px dashed #d3ad63;line-height:20px;color:var(--warn);font-weight:600}
.why{margin:7px 0 0;color:var(--ink2);font-size:16px}
h2{font-size:13.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--ink3);font-weight:600;margin:18px 0 6px}
.mis{margin:0;padding-left:22px}
.mis li{margin:6px 0;overflow-wrap:anywhere}
.steps{list-style:none;margin:18px 0 0;padding:0;border-top:1px solid var(--line)}
.steps li{display:grid;grid-template-columns:24px 1fr auto;gap:10px;padding:11px 0;border-bottom:1px solid var(--line);align-items:start}
.m{width:19px;height:19px;border-radius:50%;border:2px solid var(--line2);margin-top:3px;position:relative}
.d .m{background:var(--ok);border-color:var(--ok)}
.d .m::after{content:"";position:absolute;left:5px;top:1.5px;width:4px;height:8px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
.c .m{border-color:var(--acc);border-top-color:transparent;animation:t 1s linear infinite}
.x .m{border-color:var(--err);background:var(--err)}
.w{color:var(--ink3)}
.steps small{display:block;color:var(--ink3);font-size:15px;overflow-wrap:anywhere}
.steps .c small{color:var(--ink2)}
.steps .x small{color:var(--err)}
.tm{font:15px/1.6 var(--mono);color:var(--ink3);font-variant-numeric:tabular-nums}
.say{margin:22px 0 0;color:var(--ink2)}
@keyframes t{to{transform:rotate(1turn)}}
.ft{position:sticky;bottom:0;border-top:1px solid var(--line);background:#fff;padding:12px 16px calc(14px + env(safe-area-inset-bottom));display:grid;grid-template-columns:1fr 1fr;gap:10px}
.ft form{display:contents}
.w2{grid-column:1/3}
.mac{font-size:16px;color:var(--ink2);display:flex;align-items:center;gap:8px}
.mac::before{content:"";width:9px;height:9px;flex:none;border-radius:50%;background:var(--ink3)}
.mac.on::before{background:var(--ok)}
.btn{min-height:54px;padding:6px 10px;border:1px solid var(--line2);background:#fff;color:var(--ink);border-radius:8px;font-family:inherit;font-size:18px;font-weight:500;line-height:1.2;display:flex;align-items:center;justify-content:center;text-align:center;text-decoration:none;cursor:pointer;-webkit-appearance:none;touch-action:manipulation}
.btn:active{background:#f3f1ec}
.btn.p{background:var(--acc);border-color:var(--acc);color:#fff}
.btn.p:active{background:#2a4a80}
.btn.on{border-color:var(--acc);color:var(--acc);background:#e9edf5}
.btn:disabled{opacity:.6}
.btn:focus-visible,.top a:focus-visible{outline:3px solid #7f9ccf;outline-offset:2px}
.toast{position:absolute;left:16px;right:16px;bottom:calc(100% + 12px);margin:0 auto;width:fit-content;background:#22211f;color:#fff;padding:10px 16px;border-radius:6px;font-size:16px;text-align:center;text-wrap:balance;transition:opacity .2s}
.toast.off{opacity:0}
@media (prefers-reduced-motion:reduce){.c .m{animation:none}.toast{transition:none}}
`;

// Reads the page again (every 5 s during a preparation) and changes it only if something moved.
const SCRIPT = `
(()=>{const d=document,$=s=>d.querySelector(s);let busy=false;
const clean=()=>location.pathname+(location.search.includes("vue=offre")?"?vue=offre":"");
if(location.search.includes("info="))history.replaceState(null,"",clean());
const hide=()=>setTimeout(()=>$(".toast")?.classList.add("off"),4000);hide();
const tick=()=>{for(const e of d.querySelectorAll("[data-s]")){const s=Math.max(0,Number(e.dataset.s)+Math.floor((performance.now()-t0)/1000));e.textContent=Math.floor(s/60)+":"+String(s%60).padStart(2,"0")}};
let t0=performance.now();setInterval(tick,1000);
let last=t0;
async function read(){if(busy||d.hidden)return;busy=true;last=performance.now();try{const r=await fetch(clean(),{cache:"no-store"});const t=await r.text(),cut=(a,b)=>t.slice(t.indexOf(a),t.indexOf(b)+b.length);const p=new DOMParser().parseFromString(cut("<title>","</title>")+cut("<main","</main>"),"text/html"),n=p.querySelector("main");
if(n&&r.status<500&&n.dataset.etat!==$("main").dataset.etat&&!sent){$("main").replaceWith(n);d.title=p.title;t0=performance.now()}}catch{}finally{busy=false}}
let sent=false;
setInterval(()=>{if(performance.now()-last>=($("main").dataset.vif?5e3:3e4))read()},1000);
d.addEventListener("visibilitychange",()=>{if(!d.hidden)read()});
addEventListener("pageshow",e=>{if(e.persisted)location.reload()});
d.addEventListener("submit",e=>{if(sent){e.preventDefault();return}sent=true;setTimeout(()=>{for(const b of d.querySelectorAll("button"))b.disabled=true})});
})();`;

/** `nonce`: the only script allowed to run is ours. */
function layout(title: string, main: string, nonce: string) {
	return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#faf9f6"><meta name="format-detection" content="telephone=no"><link rel="icon" href="data:,"><title>${esc(title)}</title><style nonce="${nonce}">${CSS}</style></head>
<body>${main}<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

const button = (action: string, label: string, kind = "") =>
	`<form method="post"><button class="btn ${kind}" name="geste" value="${action}">${label}</button></form>`;
const link = (href: string, label: string, kind = "") =>
	`<a class="btn ${kind}" href="${href}">${label}</a>`;
const macLine = (online: boolean, closed: string) =>
	`<span class="mac w2${online ? " on" : ""}">${online ? "Mac allumé" : closed}</span>`;

const MONTHS = [
	"janv.",
	"févr.",
	"mars",
	"avril",
	"mai",
	"juin",
	"juil.",
	"août",
	"sept.",
	"oct.",
	"nov.",
	"déc.",
];

/** Position styles come from numbers only. Set by attribute: the page allows no foreign style. */
function bars(timeline: Timeline, fit: string) {
	const { from, to } = timeline;
	const count = to - from;
	const step = count > 24 ? 6 : count > 8 ? 3 : 1;
	let axis = "";
	for (let month = from; month < to; month += step) {
		const year =
			step > 1 && (month % 12 < step || month === from)
				? `<i> ${String(Math.floor(month / 12)).slice(2)}</i>`
				: "";
		axis += `<span style="flex:${Math.min(step, to - month)}">${MONTHS[month % 12]}${year}</span>`;
	}
	const percent = (value: number) =>
		(((Math.min(Math.max(value, from), to) - from) / count) * 100).toFixed(2);
	const row = (name: string, bar: Timeline["you"], kind: string) =>
		`<div class="fr-r"><b>${name}</b><div class="fr-t"><span class="${kind}" style="left:${percent(bar.from)}%;width:calc(${(Number(percent(bar.to)) - Number(percent(bar.from))).toFixed(2)}% - 1px)">${esc(bar.label)}</span></div></div>`;
	return `<div class="fr" style="--n:${count}"><div class="fr-ax" aria-hidden="true">${axis}</div>${row("Toi", timeline.you, "")}${row("L’offre", timeline.offer, fit)}</div>`;
}

const FIT_LABELS: Record<string, string> = {
	colle: "colle",
	a_verifier: "à vérifier",
	ne_colle_pas: "ne colle pas",
};

/** Said only when Claude moved the score by that much. */
const BIG_GAP = 15;

function reviewView({ review, ruleScore }: PhoneOffer["offer"]) {
	if (!review)
		return '<p class="norev">Score des mots-clés. Claude n’a pas relu cette offre.</p>';
	const gap = Math.abs(review.score - ruleScore) >= BIG_GAP;
	return `<div class="rev"><b>Avis de Claude</b><p>${esc(review.reason)}</p>${gap ? `<small>Les mots-clés donnaient ${Math.round(ruleScore)}.</small>` : ""}</div>`;
}

const FIT_BEFORE: Record<string, string> = {
	colle: "elles collaient",
	a_verifier: "elles étaient à vérifier",
	ne_colle_pas: "elles ne collaient pas",
};

/** "du 1er juin au 31 août 2027", "12 mois dès le 1er septembre 2027". */
function youLabel({ from, to, label }: Timeline["you"]) {
	const range = label.includes(" au ");
	const year = Math.floor((range ? to - 0.01 : from) / 12);
	return `${range ? "du " : ""}${label} ${year}`;
}

/** The bars, or the words of the ad when Claude corrected the dates: the bars come from the rules. */
function datesView(offer: PhoneOffer["offer"], timeline: Timeline | null) {
	const { review, fit, fitReason } = offer;
	if (!review?.datesQuote)
		return `${timeline ? bars(timeline, esc(fit)) : ""}<p class="why">${esc(fitReason)}.</p>`;
	const before = FIT_BEFORE[review.fitBefore ?? ""];
	return `<div class="cit">${timeline ? `<div><b>Toi</b><span>${esc(youLabel(timeline.you))}</span></div>` : ""}<div><b>L’offre</b><q class="${esc(fit)}">${esc(review.datesQuote)}</q></div></div><p class="why">Dates relues par Claude.${before ? ` Avant, ${before}.` : ""}</p>`;
}

function offerView(data: PhoneOffer, now: number) {
	const { offer, summary, timeline, macOnline, preparation } = data;
	const url = webUrl(offer.url);
	const items = summary.split("\n").filter(Boolean);
	const kept = offer.triage === "garde";
	const dismissed = offer.triage === "ecarte";
	const started =
		preparation &&
		["demandee", "en_cours", "prete"].includes(preparation.status);
	const main = started
		? link("?", "Voir la préparation", "p w2")
		: macOnline
			? button("preparer", "Préparer CV et lettre", "p w2")
			: "";
	const keep = kept
		? button("nouveau", "Gardée", "on")
		: button("garde", "Garder", main ? "" : "p");
	return {
		title: `${offer.company} · ${offer.title}`,
		body: `<p class="top"><b>${esc(ageLabel({ firstSeenAt: offer.firstSeenAt, publishedAt: offer.publishedAt ?? undefined }, now))}</b>${url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">Voir l’annonce</a>` : ""}</p>
<h1>${esc(offer.title)}</h1><p class="co">${[offer.company, offer.contractKind, offer.location].filter(Boolean).map(esc).join(" · ")}</p>
<div class="scs"><span class="big${offer.review ? "" : " kw"}" aria-label="Score ${offer.review ? "donné par Claude" : "des mots-clés"} : ${Math.round(offer.score)} sur 100">${Math.round(offer.score)}</span><span class="tag ${esc(offer.fit)}">${FIT_LABELS[offer.fit] ?? ""}</span>${offer.active ? "" : '<span class="tag">plus en ligne</span>'}</div>
${reviewView(offer)}${datesView(offer, timeline)}
<h2>La mission</h2>${items.length ? `<ul class="mis">${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>` : '<p class="co">À lire dans l’annonce.</p>'}`,
		footer: `${macLine(macOnline, "Mac fermé : à préparer plus tard")}${main}${keep}${dismissed ? button("nouveau", "Écartée", "on") : button("ecarte", "Écarter")}`,
	};
}

type Step = {
	state: "d" | "c" | "w" | "x";
	name: string;
	detail: string;
	time?: string;
};

function preparationView(
	data: PhoneOffer,
	preparation: NonNullable<PhoneOffer["preparation"]>,
	now: number,
) {
	const { offer, macOnline } = data;
	const { status, message } = preparation;
	const seconds = Math.max(0, Math.floor((now - preparation.at) / 1000));
	// Closed, the Mac is not working: no clock.
	const time = !macOnline
		? ""
		: `<span class="tm" data-s="${seconds}">${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}</span>`;
	// The Mac says what it is doing in one sentence: "Lettre : …" means that the CV is done.
	const onLetter = /^lettre\b/i.test(message ?? "");
	const detail = message?.replace(/^(?:cv|lettre)\s*[:·-]\s*/i, "") || "";
	const current = macOnline ? "c" : "w";
	const done = (name: string, text = ""): Step => ({
		state: "d",
		name,
		detail: text,
	});
	const letterWaits: Step = {
		state: "w",
		name: "Lettre",
		detail: "Commence dès que le CV est prêt",
	};
	let title = "Ton Mac prépare le CV et la lettre";
	let steps: Step[];
	let say = macOnline
		? "Tu peux fermer cette page. Une alerte te dira quand c’est prêt."
		: "Ton Mac s’est fermé. La préparation reprendra à sa réouverture, et une alerte te dira quand c’est prêt.";
	let buttons = `${button("annuler", "Annuler")}${link("?vue=offre", "Revoir l’offre", "p")}`;
	if (status === "prete") {
		title = "CV et lettre prêts";
		steps = [done("Annonce lue"), done("CV"), done("Lettre")];
		say = "À relire sur ton Mac. Rien n’est envoyé : tu relis d’abord.";
		buttons = link("?vue=offre", "Revoir l’offre", "p w2");
	} else if (status === "erreur") {
		title = "La préparation a échoué";
		steps = [
			{
				state: "x",
				name: "CV et lettre",
				detail: message ?? "Ton Mac n’a pas dit pourquoi",
			},
		];
		say = macOnline
			? "Tu peux réessayer, ou reprendre sur ton Mac."
			: "Ton Mac est fermé : à reprendre plus tard.";
		buttons = macOnline
			? `${link("?vue=offre", "Revoir l’offre")}${button("preparer", "Réessayer", "p")}`
			: link("?vue=offre", "Revoir l’offre", "p w2");
	} else if (status === "demandee") {
		steps = [
			{
				state: current,
				name: "Annonce",
				detail: macOnline
					? "Ton Mac prend la demande"
					: "Attend la réouverture du Mac",
				time,
			},
			{
				state: "w",
				name: "CV",
				detail: "Commence dès que l’annonce est lue",
			},
			letterWaits,
		];
	} else if (onLetter) {
		steps = [
			done("Annonce lue"),
			done("CV"),
			{ state: current, name: "Lettre", detail: detail || "Rédaction", time },
		];
	} else {
		steps = [
			done("Annonce lue"),
			{
				state: current,
				name: "CV",
				detail: detail || "Adaptation du contenu",
				time,
			},
			letterWaits,
		];
	}
	return {
		title,
		body: `<h1>${title}</h1><p class="co">${esc(offer.company)} · ${esc(offer.title)}</p>
<ol class="steps">${steps.map((step) => `<li class="${step.state}"><span class="m"></span><div>${step.name}${step.detail ? `<small>${esc(capital(step.detail))}</small>` : ""}</div>${step.time ?? ""}</li>`).join("")}</ol><p class="say">${say}</p>`,
		footer: `${macLine(macOnline, "Mac fermé")}${buttons}`,
	};
}

export function phonePage(
	data: PhoneOffer,
	options: { offer: boolean; notice?: string; now: number; nonce: string },
) {
	const { preparation, macOnline, offer } = data;
	const shown =
		preparation && preparation.status !== "annulee" && !options.offer
			? preparationView(data, preparation, options.now)
			: offerView(data, options.now);
	const running =
		preparation && ["demandee", "en_cours"].includes(preparation.status);
	const state = [
		preparation?.status,
		preparation?.at,
		macOnline,
		offer.triage,
		offer.active,
		offer.fit,
		// The page open on the phone shows the review as soon as it comes.
		offer.review?.at,
	].join("|");
	const notice = options.notice && NOTICES[options.notice];
	return layout(
		shown.title,
		`<main data-etat="${esc(state)}"${running ? ' data-vif="1"' : ""}><div class="b">${shown.body}</div><div class="ft">${notice ? `<div class="toast" role="status">${notice}</div>` : ""}${shown.footer}</div></main>`,
		options.nonce,
	);
}

/** The link is wrong or too old, or the database does not answer. */
export function phoneProblem(kind: "lien" | "panne", nonce: string) {
	const [title, text] =
		kind === "lien"
			? [
					"Ce lien ne marche plus",
					"Il vaut 30 jours, pour une seule offre. Retrouve l’offre dans la liste, sur ton Mac.",
				]
			: [
					"Le serveur ne répond pas",
					"Réessaie dans un instant. Le bouton « Annonce » de l’alerte marche toujours.",
				];
	return layout(
		title,
		`<main data-etat="${kind}"><div class="b"><h1>${title}</h1><p class="co">${text}</p></div>${kind === "panne" ? `<div class="ft">${link("", "Réessayer", "p w2")}</div>` : ""}</main>`,
		nonce,
	);
}
