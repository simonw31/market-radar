import { createFileRoute } from "@tanstack/react-router";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api";
import { isNotice, phonePage, phoneProblem } from "../lib/phone-page";

// What a phone alert opens. The phone only ever talks to this web server, at home or through
// Tailscale: Convex is read from here. Opening the page changes nothing, only a tap does.

const database = () =>
	new ConvexHttpClient(process.env.CONVEX_URL ?? "http://127.0.0.1:3210", {
		logger: false,
		fetch: (input, init) =>
			fetch(input, { ...init, signal: AbortSignal.timeout(8_000) }),
	});

function answer(render: (nonce: string) => string, status = 200) {
	const nonce = crypto.randomUUID();
	return new Response(render(nonce), {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			// The address holds the token: the site of the ad must never receive it.
			"referrer-policy": "same-origin",
			"x-robots-tag": "noindex, nofollow",
			"x-content-type-options": "nosniff",
			"content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
		},
	});
}

/** The token is in the address: only the reason goes to the logs. */
function outage(error: unknown) {
	console.error(
		"Fiche du téléphone :",
		error instanceof Error ? error.name : "erreur",
	);
	return answer((nonce) => phoneProblem("panne", nonce), 503);
}

async function act(token: string, action: string) {
	const client = database();
	if (action === "preparer")
		await client.mutation(api.pipeline.phonePrepare, { token });
	else if (action === "annuler")
		await client.mutation(api.pipeline.phoneCancel, { token });
	else if (action === "garde" || action === "ecarte" || action === "nouveau")
		await client.mutation(api.pipeline.phoneTriage, {
			token,
			decision: action,
		});
	else return "echec";
	return action;
}

export const Route = createFileRoute("/m/$token")({
	server: {
		handlers: {
			GET: async ({ params, request }) => {
				const search = new URL(request.url).searchParams;
				try {
					const data = await database().query(api.pipeline.phoneOffer, {
						token: params.token,
					});
					if (!data) return answer((nonce) => phoneProblem("lien", nonce), 404);
					return answer((nonce) =>
						phonePage(data, {
							offer: search.get("vue") === "offre",
							notice: search.get("info") ?? undefined,
							now: Date.now(),
							nonce,
						}),
					);
				} catch (error) {
					return outage(error);
				}
			},
			POST: async ({ params, request }) => {
				let info: string;
				try {
					info = await act(
						params.token,
						String((await request.formData()).get("geste")),
					);
				} catch (error) {
					const code =
						error instanceof ConvexError ? String(error.data?.code) : "";
					info = isNotice(code) ? code : "echec";
				}
				// Back to a plain reading: reloading the page never repeats the tap.
				const search = new URLSearchParams();
				if (info !== "preparer") search.set("info", info);
				if (["garde", "ecarte", "nouveau"].includes(info))
					search.set("vue", "offre");
				return new Response(null, {
					status: 303,
					headers: {
						location: `/m/${encodeURIComponent(params.token)}?${search}`,
						"cache-control": "no-store",
						"referrer-policy": "same-origin",
					},
				});
			},
		},
	},
});
