import { App, parseFrontMatterAliases, TFile } from "obsidian";
import {
	EMPTY_INDEX,
	INDEX_VERSION,
	NoteIndexEntry,
	SmartLinkSettings,
	VaultIndexData,
} from "./types";
import { extractKeywords, makeSummary, queryKeywordSet, stripMarkdown } from "./text";

/** A scored candidate coming out of the local pre-filter. */
export interface Candidate {
	entry: NoteIndexEntry;
	score: number;
}

/** First path segment ("Chemie/Sub/Note.md" → "Chemie", root file → ""). */
export function topFolder(path: string): string {
	const i = path.indexOf("/");
	return i === -1 ? "" : path.slice(0, i);
}

/** True if `path` sits inside `folder` (or any subfolder of it). */
function inFolder(path: string, folder: string): boolean {
	const f = folder.replace(/^\/+|\/+$/g, "");
	if (!f) return true;
	return path === f || path.startsWith(f + "/");
}

/**
 * The vault index: a small, persisted map of note → {title, headings, summary,
 * keywords, mtime}. Re-indexing is incremental (only changed files are
 * reprocessed) and the whole thing lives in the plugin's data.json, never as
 * vault-visible files.
 */
export class VaultIndex {
	private data: VaultIndexData;

	constructor(
		private app: App,
		private getSettings: () => SmartLinkSettings,
	) {
		this.data = { ...EMPTY_INDEX, entries: {} };
	}

	/** Load a previously-persisted index (or start empty on version mismatch). */
	load(stored: VaultIndexData | undefined): void {
		if (stored && stored.version === INDEX_VERSION && stored.entries) {
			this.data = stored;
		} else {
			this.data = { ...EMPTY_INDEX, entries: {} };
		}
	}

	/** Serializable snapshot for saveData(). */
	toJSON(): VaultIndexData {
		return this.data;
	}

	get size(): number {
		return Object.keys(this.data.entries).length;
	}

	get lastIndexed(): number {
		return this.data.lastIndexed;
	}

	// --- indexing ---------------------------------------------------------

	private isIndexable(file: TFile): boolean {
		if (file.extension !== "md") return false;
		const s = this.getSettings();
		if (s.excludeFolders.some((f) => inFolder(file.path, f))) return false;
		if (s.includeFolders.length > 0 && !s.includeFolders.some((f) => inFolder(file.path, f))) {
			return false;
		}
		return true;
	}

	/** Build (or rebuild) the entry for one file by reading its content. */
	private async buildEntry(file: TFile): Promise<NoteIndexEntry> {
		const cache = this.app.metadataCache.getFileCache(file);
		const headings = (cache?.headings ?? []).map((h) => h.heading).filter(Boolean);
		const aliases = (parseFrontMatterAliases(cache?.frontmatter) ?? [])
			.map((a) => String(a).toLowerCase())
			.filter(Boolean);

		let cleaned = "";
		try {
			cleaned = stripMarkdown(await this.app.vault.cachedRead(file));
		} catch {
			cleaned = "";
		}

		const summary = makeSummary(cleaned);
		// Keywords come from title + headings (weighted by being first) + body.
		const keywordSource = [file.basename, headings.join(" "), cleaned].join(" ");

		return {
			path: file.path,
			title: file.basename,
			aliases,
			headings,
			summary,
			keywords: extractKeywords(keywordSource),
			mtime: file.stat.mtime,
			size: file.stat.size,
		};
	}

	/**
	 * Incremental full pass: index new/changed files, drop deleted ones.
	 * Returns counts so callers can surface a Notice. `onProgress` is optional.
	 */
	async reindexAll(onProgress?: (done: number, total: number) => void): Promise<{
		added: number;
		updated: number;
		removed: number;
		total: number;
	}> {
		const files = this.app.vault.getMarkdownFiles().filter((f) => this.isIndexable(f));
		const livePaths = new Set(files.map((f) => f.path));

		let added = 0;
		let updated = 0;
		let removed = 0;

		// Remove entries whose files are gone or no longer indexable.
		for (const path of Object.keys(this.data.entries)) {
			if (!livePaths.has(path)) {
				delete this.data.entries[path];
				removed++;
			}
		}

		let done = 0;
		for (const file of files) {
			const existing = this.data.entries[file.path];
			const unchanged =
				existing && existing.mtime === file.stat.mtime && existing.size === file.stat.size;
			if (!unchanged) {
				this.data.entries[file.path] = await this.buildEntry(file);
				if (existing) updated++;
				else added++;
			}
			done++;
			onProgress?.(done, files.length);
		}

		this.data.lastIndexed = Date.now();
		return { added, updated, removed, total: files.length };
	}

	/** Re-index a single file (create/modify event). No-op if not indexable. */
	async updateFile(file: TFile): Promise<void> {
		if (!this.isIndexable(file)) {
			// Might have moved into an excluded folder — drop any stale entry.
			delete this.data.entries[file.path];
			return;
		}
		const existing = this.data.entries[file.path];
		if (existing && existing.mtime === file.stat.mtime && existing.size === file.stat.size) {
			return;
		}
		this.data.entries[file.path] = await this.buildEntry(file);
	}

	/** Drop a deleted file from the index. */
	removeFile(path: string): void {
		delete this.data.entries[path];
	}

	/** Handle a rename/move: drop old path, re-index under the new one. */
	async renameFile(file: TFile, oldPath: string): Promise<void> {
		delete this.data.entries[oldPath];
		await this.updateFile(file);
	}

	// --- querying ---------------------------------------------------------

	/**
	 * Entries eligible as suggestion targets for the given active file:
	 * excludes the active note itself and (optionally) restricts to the active
	 * note's top-level folder. Include/exclude folder rules were already applied
	 * at index time.
	 */
	entriesInScope(activeFile: TFile | null): NoteIndexEntry[] {
		const s = this.getSettings();
		const activeTop = activeFile ? topFolder(activeFile.path) : null;
		const all = Object.values(this.data.entries);
		return all.filter((e) => {
			if (activeFile && e.path === activeFile.path) return false;
			if (s.scopeToActiveFolder && activeTop !== null && topFolder(e.path) !== activeTop) {
				return false;
			}
			return true;
		});
	}

	/**
	 * Local pre-filter: score in-scope notes by keyword overlap with `queryText`
	 * (title/alias hits weighted higher) and return the top `limit` candidates.
	 * This narrows the field before the Gemini call so each API request stays
	 * small — and, for a whole-note query, works even with no API at all.
	 */
	prefilter(queryText: string, activeFile: TFile | null, limit: number): Candidate[] {
		const q = queryKeywordSet(queryText);
		if (q.size === 0) return [];

		const scored: Candidate[] = [];
		for (const entry of this.entriesInScope(activeFile)) {
			let score = 0;
			const titleTokens = new Set(queryKeywordSet(entry.title));
			const aliasTokens = new Set(entry.aliases.flatMap((a) => Array.from(queryKeywordSet(a))));

			for (const kw of entry.keywords) {
				if (q.has(kw)) score += 1;
			}
			// Boost when the query mentions the note's own title/alias words.
			for (const t of titleTokens) if (q.has(t)) score += 4;
			for (const t of aliasTokens) if (q.has(t)) score += 3;

			if (score > 0) scored.push({ entry, score });
		}

		scored.sort((a, b) => b.score - a.score);
		return scored.slice(0, limit);
	}
}
