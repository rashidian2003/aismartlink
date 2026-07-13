import { requestUrl } from "obsidian";
import { NoteIndexEntry, SmartLinkMatch } from "./types";

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export class GeminiError extends Error {
	constructor(
		message: string,
		public readonly kind: "auth" | "quota" | "network" | "parse" | "api",
	) {
		super(message);
	}
}

/** A candidate note passed to the matcher (title + short summary only). */
export interface MatchCandidate {
	entry: NoteIndexEntry;
}

export interface MatchOptions {
	/** Cap on how many matches to return. */
	maxSuggestions: number;
	/** Optional AbortSignal-like check: return true to discard a stale request. */
	isCancelled?: () => boolean;
}

function buildMatchPrompt(queryText: string, candidates: NoteIndexEntry[], max: number): string {
	const list = candidates
		.map((c, i) => {
			const summary = c.summary ? ` — ${c.summary}` : "";
			return `${i + 1}. "${c.title}"${summary}`;
		})
		.join("\n");

	return [
		"You help an author cross-link notes in a personal knowledge base (Obsidian).",
		"Below is a piece of text the author is currently writing, followed by a numbered list of EXISTING notes (title — short summary).",
		"Identify which existing notes, if any, are conceptually related enough that the author would genuinely want an inline [[wikilink]] to them from this text.",
		"",
		"Rules:",
		"- Only choose from the candidate list. NEVER invent a title that is not listed.",
		"- Judge conceptual/topical relevance, not just shared words. Skip loose or coincidental matches.",
		`- Return at most ${max} matches, most relevant first.`,
		"- confidence is a number from 0 to 1 (your certainty the author wants this link).",
		"- reason is a short phrase (max 15 words) explaining the connection, in the language of the text.",
		"",
		"Respond with STRICT JSON only — no markdown, no code fences, no commentary.",
		'Format: {"matches":[{"title":"...","confidence":0.0,"reason":"..."}]}. If nothing fits, return {"matches":[]}.',
		"",
		"TEXT THE AUTHOR IS WRITING:",
		queryText,
		"",
		"EXISTING NOTES:",
		list,
	].join("\n");
}

export class GeminiClient {
	constructor(
		private getApiKey: () => string,
		private getModel: () => string,
	) {}

	/**
	 * Ask Gemini which of the shortlisted candidate notes the given text relates
	 * to. Returns matches resolved back to real vault paths; hallucinated titles
	 * (not in the candidate set) are dropped. Retries once on malformed JSON.
	 */
	async matchNotes(
		queryText: string,
		candidates: NoteIndexEntry[],
		opts: MatchOptions,
	): Promise<SmartLinkMatch[]> {
		if (candidates.length === 0) return [];
		const prompt = buildMatchPrompt(queryText, candidates, opts.maxSuggestions);

		let lastErr: GeminiError | null = null;
		for (let attempt = 0; attempt < 2; attempt++) {
			if (opts.isCancelled?.()) return [];
			const raw = await this.callApi(prompt);
			if (opts.isCancelled?.()) return [];
			try {
				return resolveMatches(raw, candidates, opts.maxSuggestions);
			} catch (e) {
				lastErr = new GeminiError(
					`Gemini returned a malformed response: ${(e as Error).message}`,
					"parse",
				);
			}
		}
		throw lastErr;
	}

	private async callApi(prompt: string): Promise<string> {
		const apiKey = this.getApiKey().trim();
		if (!apiKey) {
			throw new GeminiError(
				"No Gemini API key configured. Add one in Settings → Smart Link.",
				"auth",
			);
		}
		const model = this.getModel().trim() || "gemini-2.0-flash";
		const url = `${API_BASE}/${encodeURIComponent(model)}:generateContent`;

		let response;
		try {
			response = await requestUrl({
				url,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"x-goog-api-key": apiKey,
				},
				body: JSON.stringify({
					contents: [{ parts: [{ text: prompt }] }],
					generationConfig: {
						temperature: 0.2,
						response_mime_type: "application/json",
					},
				}),
				throw: false,
			});
		} catch (e) {
			throw new GeminiError(
				`Network error while contacting Gemini: ${(e as Error).message}`,
				"network",
			);
		}

		if (response.status === 401 || response.status === 403) {
			throw new GeminiError("Gemini rejected the API key (401/403). Check it in settings.", "auth");
		}
		if (response.status === 429) {
			throw new GeminiError(
				"Gemini rate limit / quota exceeded (429). Wait a bit and try again, or check your quota in Google AI Studio.",
				"quota",
			);
		}
		if (response.status >= 400) {
			let detail = "";
			try {
				detail = response.json?.error?.message ?? "";
			} catch {
				/* body not JSON */
			}
			throw new GeminiError(
				`Gemini API error ${response.status}${detail ? `: ${detail}` : ""}`,
				"api",
			);
		}

		const body = response.json;
		const text: string | undefined =
			body?.candidates?.[0]?.content?.parts
				?.map((p: { text?: string }) => p.text ?? "")
				.join("") ?? undefined;
		if (!text) {
			const reason = body?.candidates?.[0]?.finishReason ?? body?.promptFeedback?.blockReason;
			throw new GeminiError(`Gemini returned no text${reason ? ` (reason: ${reason})` : ""}.`, "api");
		}
		return text;
	}
}

/**
 * Parse Gemini's JSON and resolve each match's title back to an actual
 * candidate (case-insensitive, tolerant of surrounding markup). Titles that
 * don't correspond to a real candidate are discarded so we never suggest a
 * link to a note that doesn't exist.
 */
export function resolveMatches(
	raw: string,
	candidates: NoteIndexEntry[],
	max: number,
): SmartLinkMatch[] {
	let text = raw.trim();
	const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
	if (fence) text = fence[1].trim();
	if (!text.startsWith("{") && !text.startsWith("[")) {
		const start = text.search(/[[{]/);
		if (start >= 0) text = text.slice(start);
	}

	const parsed = JSON.parse(text);
	const arr: unknown = Array.isArray(parsed) ? parsed : parsed?.matches;
	if (!Array.isArray(arr)) throw new Error("no 'matches' array found");

	const byTitle = new Map<string, NoteIndexEntry>();
	for (const c of candidates) byTitle.set(c.title.toLowerCase(), c);

	const out: SmartLinkMatch[] = [];
	const usedPaths = new Set<string>();
	for (const item of arr) {
		if (typeof item !== "object" || item === null) continue;
		const m = item as Record<string, unknown>;
		const title = typeof m.title === "string" ? m.title.trim() : "";
		if (!title) continue;

		const entry = byTitle.get(title.toLowerCase());
		if (!entry) continue; // hallucinated / not a real candidate
		if (usedPaths.has(entry.path)) continue; // de-dupe
		usedPaths.add(entry.path);

		let confidence = typeof m.confidence === "number" ? m.confidence : Number(m.confidence);
		if (!isFinite(confidence)) confidence = 0;
		confidence = Math.max(0, Math.min(1, confidence));

		const reason = typeof m.reason === "string" ? m.reason.trim() : "";
		out.push({ title: entry.title, path: entry.path, confidence, reason });
	}

	out.sort((a, b) => b.confidence - a.confidence);
	return out.slice(0, max);
}
