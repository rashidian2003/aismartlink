import { Editor, Platform, TFile } from "obsidian";
import type SmartLinkPlugin from "./main";
import { SmartLinkMatch } from "./types";
import { stripMarkdown } from "./text";

/** What the plugin needs to render an indicator update. */
export interface LiveContext {
	matches: SmartLinkMatch[];
	/** 1-based document line to mark, or null to clear. */
	lineNumber: number | null;
	editor: Editor | null;
	file: TFile | null;
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True if the raw paragraph already contains a wikilink to this match. */
function paragraphAlreadyLinks(rawParagraph: string, match: SmartLinkMatch): boolean {
	const base = match.path ? (match.path.split("/").pop() ?? "").replace(/\.md$/, "") : "";
	const names = [match.title, base].filter(Boolean).map(escapeRegExp);
	if (names.length === 0) return false;
	const re = new RegExp(`\\[\\[[^\\]]*(?:${names.join("|")})[^\\]]*\\]\\]`, "i");
	return re.test(rawParagraph);
}

/** The paragraph surrounding the cursor plus the cursor's 1-based line. */
function extractParagraph(editor: Editor): { text: string; lineNumber: number } | null {
	const cur = editor.getCursor();
	const total = editor.lineCount();
	const blank = (n: number) => editor.getLine(n).trim() === "";
	if (blank(cur.line)) return null;

	let start = cur.line;
	let end = cur.line;
	while (start > 0 && !blank(start - 1)) start--;
	while (end < total - 1 && !blank(end + 1)) end++;

	const lines: string[] = [];
	for (let i = start; i <= end; i++) lines.push(editor.getLine(i));
	return { text: lines.join("\n"), lineNumber: cur.line + 1 };
}

/**
 * Live typing detection (Deliverable 3). Debounces editor changes, extracts the
 * current paragraph, runs the same local pre-filter → Gemini pipeline as the
 * manual command, and reports matches to the plugin for the non-intrusive
 * indicator. Fully async: it never blocks the editor, and responses for text
 * the user has already typed past are discarded (generation counter).
 */
export class LiveSuggest {
	private timer: number | null = null;
	private generation = 0;
	private lastSnippet = "";
	/** The most recent matches (read by the indicator click handler). */
	current: SmartLinkMatch[] = [];

	constructor(
		private plugin: SmartLinkPlugin,
		private onUpdate: (ctx: LiveContext) => void,
	) {}

	private get settings() {
		return this.plugin.data.settings;
	}

	/** Whether live detection should run at all in the current environment. */
	enabled(): boolean {
		const s = this.settings;
		if (!s.liveDetection) return false;
		if (Platform.isMobile && !s.liveDetectionOnMobile) return false;
		if (!s.apiKey.trim()) return false;
		return true;
	}

	/** Called on every editor change (typing). */
	onEditorChange(editor: Editor, file: TFile | null): void {
		if (!this.enabled()) return;
		// Existing suggestions are now stale — hide them, recompute after a pause.
		this.hideIndicator(editor, file);
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.compute(editor, file);
		}, Math.max(300, this.settings.debounceMs));
	}

	/** Hide the indicator (keeps any in-flight request; it will be discarded). */
	private hideIndicator(editor: Editor | null, file: TFile | null): void {
		this.current = [];
		this.onUpdate({ matches: [], lineNumber: null, editor, file });
	}

	/** Cancel everything and clear the indicator (leaf change, toggle off, unload). */
	reset(): void {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		this.generation++;
		this.lastSnippet = "";
		this.hideIndicator(null, null);
	}

	private async compute(editor: Editor, file: TFile | null): Promise<void> {
		if (!this.enabled() || !file || file.extension !== "md") return;

		const para = extractParagraph(editor);
		if (!para) {
			this.hideIndicator(editor, file);
			return;
		}
		const snippet = stripMarkdown(para.text);
		if (snippet.length < 25) {
			this.hideIndicator(editor, file);
			return;
		}

		const gen = ++this.generation;
		const candidates = this.plugin.index.prefilter(
			snippet,
			file,
			this.settings.maxCandidates,
		);
		if (candidates.length === 0) {
			this.hideIndicator(editor, file);
			return;
		}

		let matches: SmartLinkMatch[];
		try {
			matches = await this.plugin.gemini.matchNotes(
				snippet,
				candidates.map((c) => c.entry),
				{
					maxSuggestions: this.settings.maxSuggestions,
					isCancelled: () => gen !== this.generation,
				},
			);
		} catch {
			// Live detection stays silent on errors — no nagging while typing.
			if (gen === this.generation) this.hideIndicator(editor, file);
			return;
		}
		if (gen !== this.generation) return; // user kept typing — discard.

		matches = matches
			.filter((m) => m.confidence >= this.settings.confidenceThreshold)
			.filter((m) => !paragraphAlreadyLinks(para.text, m));

		this.lastSnippet = snippet;
		this.current = matches;
		this.onUpdate({
			matches,
			lineNumber: matches.length > 0 ? para.lineNumber : null,
			editor,
			file,
		});
	}
}
