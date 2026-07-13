import { App, Editor, Modal, Notice, TFile } from "obsidian";
import { SmartLinkMatch } from "./types";
import { existingLinkTargets, insertLinkAtCursor } from "./linkUtils";

/**
 * Results panel for the manual "Suggest links for current note" command
 * (Deliverable 2). Lists each Gemini match with its confidence and reason, and
 * lets the user insert a [[wikilink]] with one click or jump to the note.
 * Notes the current note already links to are shown as "Already linked".
 */
export class SuggestModal extends Modal {
	private alreadyLinked: Set<string>;

	constructor(
		app: App,
		private activeFile: TFile,
		private editor: Editor | null,
		private matches: SmartLinkMatch[],
	) {
		super(app);
		this.alreadyLinked = existingLinkTargets(app, activeFile);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("sml-modal");

		contentEl.createEl("h3", {
			text: `Smart Link — ${this.activeFile.basename}`,
			cls: "sml-modal-title",
		});

		if (this.matches.length === 0) {
			contentEl.createEl("p", {
				text: "No related notes found above the confidence threshold. Try lowering the threshold in settings, or reindex the vault.",
				cls: "sml-empty",
			});
			return;
		}

		const list = contentEl.createDiv({ cls: "sml-suggestion-list" });
		for (const match of this.matches) {
			this.renderRow(list, match);
		}
	}

	private renderRow(parent: HTMLElement, match: SmartLinkMatch): void {
		const row = parent.createDiv({ cls: "sml-suggestion" });

		const head = row.createDiv({ cls: "sml-suggestion-head" });
		head.createSpan({ cls: "sml-suggestion-title", text: match.title });
		const pct = Math.round(match.confidence * 100);
		const badge = head.createSpan({ cls: "sml-confidence", text: `${pct}%` });
		badge.addClass(pct >= 80 ? "sml-conf-high" : pct >= 60 ? "sml-conf-mid" : "sml-conf-low");

		if (match.reason) {
			row.createDiv({ cls: "sml-suggestion-reason", text: match.reason });
		}

		const actions = row.createDiv({ cls: "sml-suggestion-actions" });
		const isLinked = match.path ? this.alreadyLinked.has(match.path) : false;

		const insertBtn = actions.createEl("button", {
			cls: "mod-cta sml-insert-btn",
			text: isLinked ? "Already linked" : "Insert [[link]]",
		});
		insertBtn.disabled = isLinked || !this.editor || !match.path;
		insertBtn.onclick = () => this.doInsert(match, insertBtn);

		const openBtn = actions.createEl("button", { text: "Open" });
		openBtn.onclick = () => {
			if (!match.path) return;
			const target = this.app.vault.getAbstractFileByPath(match.path);
			if (target instanceof TFile) {
				void this.app.workspace.getLeaf(true).openFile(target);
			}
		};
	}

	private doInsert(match: SmartLinkMatch, btn: HTMLButtonElement): void {
		if (!this.editor || !match.path) return;
		insertLinkAtCursor(this.app, this.editor, match.path, this.activeFile.path);
		this.alreadyLinked.add(match.path);
		btn.disabled = true;
		btn.setText("Inserted ✓");
		new Notice(`Linked "${match.title}" at cursor.`);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
