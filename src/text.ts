/**
 * Lightweight, dependency-free text helpers used by the indexer and the local
 * pre-filter. Everything here is pure and fast so it can run on the main thread
 * (and on mobile) without noticeable lag.
 */

/** Common German + English function words we never want as index keywords. */
const STOPWORDS = new Set<string>([
	// English
	"the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had",
	"her", "was", "one", "our", "out", "day", "get", "has", "him", "his", "how",
	"its", "may", "new", "now", "old", "see", "two", "way", "who", "boy", "did",
	"use", "with", "this", "that", "from", "they", "will", "would", "there",
	"their", "what", "which", "when", "make", "like", "time", "just", "into",
	"than", "then", "them", "some", "such", "also", "each", "here", "have",
	"more", "most", "over", "only", "very", "your", "about", "these", "those",
	// German
	"der", "die", "das", "und", "oder", "ein", "eine", "einen", "einem", "einer",
	"ist", "sind", "war", "waren", "wird", "werden", "wurde", "wurden", "hat",
	"haben", "hatte", "hatten", "sich", "auch", "auf", "aus", "bei", "bis", "dem",
	"den", "des", "dass", "durch", "für", "hier", "ich", "ihr", "ihre", "man",
	"mit", "nach", "nicht", "noch", "nur", "sein", "seine", "sowie", "über",
	"und", "vom", "von", "vor", "wie", "wenn", "weil", "wird", "zum", "zur",
	"zwischen", "kann", "können", "soll", "sollen", "muss", "müssen", "als",
	"also", "am", "an", "im", "in", "ist", "oder", "sondern", "damit",
]);

/** Strip frontmatter, code, and common markdown markup to plain-ish prose. */
export function stripMarkdown(md: string): string {
	let text = md;
	// YAML frontmatter block at the very start.
	text = text.replace(/^---\n[\s\S]*?\n---\n?/, "");
	// Fenced code blocks.
	text = text.replace(/```[\s\S]*?```/g, " ");
	// Inline code.
	text = text.replace(/`[^`]*`/g, " ");
	// Images / links: keep the visible label, drop the target.
	text = text.replace(/!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, " $1 "); // wikilinks
	text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, " $1 "); // md links
	// Headings / emphasis / list / quote markers.
	text = text.replace(/^#{1,6}\s+/gm, "");
	text = text.replace(/[*_~>#]+/g, " ");
	text = text.replace(/^\s*[-+]\s+/gm, " ");
	// Collapse whitespace.
	text = text.replace(/\s+/g, " ").trim();
	return text;
}

/** Build a short one-line summary (~maxLen chars) from cleaned note prose. */
export function makeSummary(cleaned: string, maxLen = 280): string {
	if (cleaned.length <= maxLen) return cleaned;
	// Prefer to cut on a sentence/word boundary near the limit.
	const slice = cleaned.slice(0, maxLen);
	const lastStop = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("? "), slice.lastIndexOf("! "));
	if (lastStop > maxLen * 0.5) return slice.slice(0, lastStop + 1).trim();
	const lastSpace = slice.lastIndexOf(" ");
	return (lastSpace > maxLen * 0.5 ? slice.slice(0, lastSpace) : slice).trim() + "…";
}

/**
 * Tokenize into lowercased word tokens. Unicode-aware so German umlauts and
 * other letters survive; drops numbers-only tokens and very short tokens.
 */
export function tokenize(text: string): string[] {
	const lowered = text.toLowerCase();
	const raw = lowered.split(/[^\p{L}\p{N}]+/u);
	const out: string[] = [];
	for (const t of raw) {
		if (t.length < 3) continue;
		if (/^\d+$/.test(t)) continue;
		out.push(t);
	}
	return out;
}

/**
 * Extract up to `limit` distinct keyword tokens (stopwords removed), preserving
 * first-seen order so the most prominent early terms win when we cap.
 */
export function extractKeywords(text: string, limit = 40): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const t of tokenize(text)) {
		if (STOPWORDS.has(t)) continue;
		if (seen.has(t)) continue;
		seen.add(t);
		out.push(t);
		if (out.length >= limit) break;
	}
	return out;
}

/** Keyword set for a query snippet (used by the pre-filter). */
export function queryKeywordSet(text: string): Set<string> {
	const set = new Set<string>();
	for (const t of tokenize(text)) {
		if (!STOPWORDS.has(t)) set.add(t);
	}
	return set;
}
