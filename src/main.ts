import { Editor, MarkdownView, Notice, Plugin, TFile } from "obsidian";
import { EditorView } from "@codemirror/view";
import { GeminiClient, GeminiError } from "./geminiClient";
import { liveGutterExtension, setSuggestLine } from "./liveGutter";
import { LiveContext, LiveSuggest } from "./liveSuggest";
import { SmartLinkSettingTab } from "./settingsTab";
import { SuggestModal } from "./suggestModal";
import { stripMarkdown } from "./text";
import { DEFAULT_SETTINGS, EMPTY_INDEX, PluginData, SmartLinkMatch } from "./types";
import { VaultIndex } from "./vaultIndex";

/** Obsidian's Editor exposes the underlying CM6 view as `.cm`. */
function cmView(editor: Editor | null | undefined): EditorView | undefined {
	return (editor as unknown as { cm?: EditorView } | null | undefined)?.cm;
}

const DEFAULT_DATA: PluginData = {
	settings: DEFAULT_SETTINGS,
	index: EMPTY_INDEX,
};

/** Max characters of note text sent to Gemini (keeps the prompt small/fast). */
const MAX_QUERY_CHARS = 4000;
const MAX_PREFILTER_CHARS = 6000;
/** Debounce for persisting index changes to data.json. */
const INDEX_SAVE_DEBOUNCE = 4000;

export default class SmartLinkPlugin extends Plugin {
	data: PluginData = DEFAULT_DATA;
	gemini!: GeminiClient;
	index!: VaultIndex;
	liveSuggest!: LiveSuggest;

	private indexSaveTimer: number | null = null;
	private reindexing = false;
	/** True once the initial vault reconcile has run — gates incremental events. */
	private ready = false;
	private statusBarEl: HTMLElement | null = null;

	async onload(): Promise<void> {
		await this.loadPluginData();

		this.gemini = new GeminiClient(
			() => this.data.settings.apiKey,
			() => this.data.settings.model,
		);
		this.index = new VaultIndex(this.app, () => this.data.settings);
		this.index.load(this.data.index);

		this.addSettingTab(new SmartLinkSettingTab(this.app, this));

		this.addRibbonIcon("link", "Smart Link: suggest links for this note", () =>
			void this.suggestLinksForCurrentNote(),
		);

		this.addCommand({
			id: "suggest-current-note",
			name: "Suggest links for current note",
			editorCallback: (editor, view) =>
				void this.suggestLinksForCurrentNote(editor, view.file ?? undefined),
		});
		this.addCommand({
			id: "reindex-vault",
			name: "Rebuild vault index",
			callback: () => void this.rebuildIndex(),
		});

		// --- live typing detection (Deliverable 3) ---
		this.liveSuggest = new LiveSuggest(this, (ctx) => this.renderLiveIndicator(ctx));

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("sml-statusbar");
		this.statusBarEl.addEventListener("click", () => this.openLiveSuggestions());

		this.registerEditorExtension(liveGutterExtension(() => this.openLiveSuggestions()));

		this.registerEvent(
			this.app.workspace.on("editor-change", (editor, info) => {
				this.liveSuggest.onEditorChange(editor, info.file ?? null);
			}),
		);
		// Context changes when switching notes — clear any stale indicator.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.liveSuggest.reset()),
		);

		// Keep the index fresh incrementally via metadata/vault events.
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file instanceof TFile) void this.onFileChanged(file);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile) {
					this.index.removeFile(file.path);
					this.scheduleIndexSave();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (file instanceof TFile) void this.onFileRenamed(file, oldPath);
			}),
		);

		// Reconcile the index once the vault is ready (incremental — cheap).
		this.app.workspace.onLayoutReady(() => void this.initialReindex());
	}

	onunload(): void {
		this.liveSuggest?.reset();
		if (this.indexSaveTimer !== null) {
			window.clearTimeout(this.indexSaveTimer);
			this.indexSaveTimer = null;
			// Best-effort flush of any pending index changes.
			void this.savePluginData();
		}
	}

	// --- live indicator (status bar + gutter margin icon) -----------------

	/** Update the status-bar hint and the editor's margin icon for a result. */
	private renderLiveIndicator(ctx: LiveContext): void {
		const n = ctx.matches.length;

		if (this.statusBarEl) {
			this.statusBarEl.empty();
			if (n > 0) {
				this.statusBarEl.createSpan({ text: `🔗 ${n}` });
				this.statusBarEl.addClass("sml-statusbar-active");
				this.statusBarEl.setAttr(
					"aria-label",
					`${n} link suggestion${n === 1 ? "" : "s"} for this paragraph`,
				);
			} else {
				this.statusBarEl.removeClass("sml-statusbar-active");
				this.statusBarEl.removeAttribute("aria-label");
			}
		}

		if (n > 0 && ctx.lineNumber != null) {
			const view =
				cmView(ctx.editor) ??
				cmView(this.app.workspace.getActiveViewOfType(MarkdownView)?.editor);
			view?.dispatch({ effects: setSuggestLine.of(ctx.lineNumber) });
		} else if (ctx.editor) {
			// Targeted clear (e.g. a keystroke hide on the same editor).
			cmView(ctx.editor)?.dispatch({ effects: setSuggestLine.of(null) });
		} else {
			// Reset / leaf change with no editor — clear every open markdown pane.
			for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
				const v = leaf.view;
				if (v instanceof MarkdownView) {
					cmView(v.editor)?.dispatch({ effects: setSuggestLine.of(null) });
				}
			}
		}
	}

	/** Open the suggestion list for the current live matches. */
	openLiveSuggestions(): void {
		if (this.liveSuggest.current.length === 0) {
			new Notice("No link suggestions for this paragraph right now.");
			return;
		}
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") return;
		const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null;
		new SuggestModal(this.app, file, editor, this.liveSuggest.current).open();
	}

	// --- indexing ---------------------------------------------------------

	private async onFileChanged(file: TFile): Promise<void> {
		// Ignore the flurry of cache-resolution events during startup; the
		// initial reconcile covers those in one pass.
		if (!this.ready) return;
		await this.index.updateFile(file);
		this.scheduleIndexSave();
	}

	private async onFileRenamed(file: TFile, oldPath: string): Promise<void> {
		if (!this.ready) return;
		await this.index.renameFile(file, oldPath);
		this.scheduleIndexSave();
	}

	private async initialReindex(): Promise<void> {
		const firstBuild = this.index.size === 0;
		const result = await this.runReindex();
		this.ready = true;
		if (result && firstBuild) {
			new Notice(`Smart Link: indexed ${result.total} notes.`);
		}
	}

	/** User-triggered full rebuild (from settings or command). */
	async rebuildIndex(): Promise<void> {
		const result = await this.runReindex();
		if (result) {
			new Notice(
				`Smart Link: index rebuilt — ${result.total} notes (${result.added} new, ${result.updated} updated, ${result.removed} removed).`,
			);
		}
	}

	private async runReindex() {
		if (this.reindexing) return null;
		this.reindexing = true;
		try {
			const result = await this.index.reindexAll();
			await this.savePluginData();
			return result;
		} catch (e) {
			new Notice(`Smart Link: indexing failed — ${(e as Error).message}`);
			return null;
		} finally {
			this.reindexing = false;
		}
	}

	private scheduleIndexSave(): void {
		if (this.indexSaveTimer !== null) window.clearTimeout(this.indexSaveTimer);
		this.indexSaveTimer = window.setTimeout(() => {
			this.indexSaveTimer = null;
			void this.savePluginData();
		}, INDEX_SAVE_DEBOUNCE);
	}

	// --- the manual "Suggest links" command -------------------------------

	async suggestLinksForCurrentNote(editor?: Editor, file?: TFile): Promise<void> {
		const activeFile = file ?? this.app.workspace.getActiveFile();
		if (!activeFile || activeFile.extension !== "md") {
			new Notice("Open a markdown note first.");
			return;
		}
		if (!this.data.settings.apiKey.trim()) {
			new Notice("Add your Gemini API key in Settings → Smart Link first.");
			return;
		}
		const activeEditor =
			editor ?? this.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null;

		const cleaned = stripMarkdown(await this.app.vault.cachedRead(activeFile));
		if (cleaned.trim().length < 20) {
			new Notice("This note is too short to find related notes.");
			return;
		}

		const candidates = this.index.prefilter(
			cleaned.slice(0, MAX_PREFILTER_CHARS),
			activeFile,
			this.data.settings.maxCandidates,
		);
		if (candidates.length === 0) {
			new Notice("No candidate notes in scope. Reindex, or widen your folder scope in settings.");
			return;
		}

		const notice = new Notice("Smart Link: finding related notes…", 0);
		let matches: SmartLinkMatch[];
		try {
			matches = await this.gemini.matchNotes(
				cleaned.slice(0, MAX_QUERY_CHARS),
				candidates.map((c) => c.entry),
				{ maxSuggestions: this.data.settings.maxSuggestions },
			);
		} catch (e) {
			notice.hide();
			const msg = e instanceof GeminiError ? e.message : (e as Error).message;
			new Notice(`Smart Link: ${msg}`, 8000);
			return;
		}
		notice.hide();

		const filtered = matches.filter((m) => m.confidence >= this.data.settings.confidenceThreshold);
		new SuggestModal(this.app, activeFile, activeEditor, filtered).open();
	}

	// --- persistence ------------------------------------------------------

	async loadPluginData(): Promise<void> {
		const stored = (await this.loadData()) as Partial<PluginData> | null;
		this.data = {
			settings: { ...DEFAULT_SETTINGS, ...(stored?.settings ?? {}) },
			index: stored?.index ?? { ...EMPTY_INDEX, entries: {} },
		};
	}

	async savePluginData(): Promise<void> {
		this.data.index = this.index.toJSON();
		try {
			await this.saveData(this.data);
		} catch (e) {
			new Notice(`Smart Link: failed to save data — ${(e as Error).message}`);
			throw e;
		}
	}
}
