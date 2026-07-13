/** Manual-confirm (default) vs. automatic insertion of the suggested link. */
export type SuggestionMode = "manual" | "aggressive";

/** One indexed note. Kept deliberately small so the whole index fits in data.json. */
export interface NoteIndexEntry {
	/** Vault-relative path, e.g. "Chemie/Redoxreaktionen.md". */
	path: string;
	/** Note title (file basename). */
	title: string;
	/** Aliases from frontmatter (`aliases:`), lowercased for matching. */
	aliases: string[];
	/** Section headings inside the note. */
	headings: string[];
	/** Short cleaned excerpt / one-line summary used in the Gemini prompt. */
	summary: string;
	/** Lowercased tokens for the local pre-filter (title + headings + body). */
	keywords: string[];
	/** File modification time — drives incremental re-indexing. */
	mtime: number;
	/** File size in bytes (cheap change signal alongside mtime). */
	size: number;
}

/** The persisted vault index (stored inside the plugin's data.json, never as vault files). */
export interface VaultIndexData {
	/** Schema version so we can invalidate on breaking changes. */
	version: number;
	/** Entries keyed by vault path. */
	entries: Record<string, NoteIndexEntry>;
	/** Epoch ms of the last full/incremental pass. */
	lastIndexed: number;
}

/** A single link suggestion surfaced to the user. */
export interface SmartLinkMatch {
	/** Title exactly as it should appear inside [[...]]. */
	title: string;
	/** Resolved vault path of the target note (undefined if unresolved). */
	path?: string;
	/** 0..1 model confidence. */
	confidence: number;
	/** One-line human explanation of why it's related. */
	reason: string;
}

export interface SmartLinkSettings {
	apiKey: string;
	model: string;

	/** Manual confirm vs. aggressive auto-insert (auto-insert lands in a later deliverable). */
	suggestionMode: SuggestionMode;
	/** Only surface matches at or above this confidence (0..1). */
	confidenceThreshold: number;
	/** How many notes the local pre-filter shortlists before the Gemini call. */
	maxCandidates: number;
	/** Max suggestions shown/returned per run. */
	maxSuggestions: number;

	/**
	 * When true, only match against notes sharing the active note's top-level
	 * folder (e.g. writing in Chemie/ won't pull a Programmieren/ note).
	 */
	scopeToActiveFolder: boolean;
	/** If non-empty, ONLY these folders are indexed/suggested (whitelist). */
	includeFolders: string[];
	/** Folders never indexed or suggested (e.g. daily notes, scratch). */
	excludeFolders: string[];

	/** Live-typing debounce (ms) — used by the live-detection deliverable. */
	debounceMs: number;
	/** Master toggle for live typing detection (later deliverable). */
	liveDetection: boolean;
	/** Allow live detection on mobile (off by default to save battery/data). */
	liveDetectionOnMobile: boolean;
}

export interface PluginData {
	settings: SmartLinkSettings;
	index: VaultIndexData;
}

export const INDEX_VERSION = 1;

export const EMPTY_INDEX: VaultIndexData = {
	version: INDEX_VERSION,
	entries: {},
	lastIndexed: 0,
};

export const DEFAULT_SETTINGS: SmartLinkSettings = {
	apiKey: "",
	model: "gemini-2.0-flash",
	suggestionMode: "manual",
	confidenceThreshold: 0.6,
	maxCandidates: 20,
	maxSuggestions: 5,
	scopeToActiveFolder: false,
	includeFolders: [],
	excludeFolders: [],
	debounceMs: 1500,
	liveDetection: false,
	liveDetectionOnMobile: false,
};

export const KNOWN_MODELS = [
	"gemini-2.0-flash",
	"gemini-2.0-flash-lite",
	"gemini-2.5-flash",
	"gemini-2.5-pro",
];
