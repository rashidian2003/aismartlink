import { App, PluginSettingTab, Setting } from "obsidian";
import type SmartLinkPlugin from "./main";
import { KNOWN_MODELS } from "./types";

/** Parse a newline/comma-separated folder list into a clean array. */
function parseFolders(raw: string): string[] {
	return raw
		.split(/[\n,]/)
		.map((s) => s.trim().replace(/^\/+|\/+$/g, ""))
		.filter(Boolean);
}

export class SmartLinkSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: SmartLinkPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.data.settings;
		containerEl.empty();

		new Setting(containerEl).setName("Gemini API").setHeading();

		new Setting(containerEl)
			.setName("API key")
			.setDesc(
				"⚠️ Stored in plain text in this vault's plugin data (data.json). " +
					"Don't sync this vault to untrusted services, and never commit data.json to git.",
			)
			.addText((t) => {
				t.inputEl.type = "password";
				t.setPlaceholder("AIza…")
					.setValue(s.apiKey)
					.onChange(async (v) => {
						s.apiKey = v.trim();
						await this.plugin.savePluginData();
					});
			});

		new Setting(containerEl)
			.setName("Model")
			.setDesc("Pick a known model or type any Gemini model id — new models work as Google ships them.")
			.addDropdown((dd) => {
				for (const m of KNOWN_MODELS) dd.addOption(m, m);
				dd.addOption("__custom__", "Custom (type below)");
				dd.setValue(KNOWN_MODELS.includes(s.model) ? s.model : "__custom__");
				dd.onChange(async (v) => {
					if (v !== "__custom__") {
						s.model = v;
						await this.plugin.savePluginData();
						this.display();
					}
				});
			})
			.addText((t) =>
				t
					.setPlaceholder("gemini-…")
					.setValue(s.model)
					.onChange(async (v) => {
						if (v.trim()) {
							s.model = v.trim();
							await this.plugin.savePluginData();
						}
					}),
			);

		new Setting(containerEl).setName("Matching").setHeading();

		new Setting(containerEl)
			.setName("Confidence threshold")
			.setDesc("Only surface suggestions at or above this confidence. Higher = fewer, more certain links.")
			.addSlider((sl) =>
				sl
					.setLimits(0, 1, 0.05)
					.setValue(s.confidenceThreshold)
					.setDynamicTooltip()
					.onChange(async (v) => {
						s.confidenceThreshold = v;
						await this.plugin.savePluginData();
					}),
			);

		new Setting(containerEl)
			.setName("Max suggestions")
			.setDesc("Most suggestions shown per run.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.setValue(String(s.maxSuggestions)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 1 && n <= 20) {
						s.maxSuggestions = n;
						await this.plugin.savePluginData();
					}
				});
			});

		new Setting(containerEl)
			.setName("Shortlist size")
			.setDesc(
				"How many notes the fast local pre-filter shortlists before the Gemini call. " +
					"Larger = better recall but bigger, slower API calls.",
			)
			.addText((t) => {
				t.inputEl.type = "number";
				t.setValue(String(s.maxCandidates)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 5 && n <= 100) {
						s.maxCandidates = n;
						await this.plugin.savePluginData();
					}
				});
			});

		new Setting(containerEl).setName("Scope").setHeading();

		new Setting(containerEl)
			.setName("Restrict to the active note's folder")
			.setDesc(
				"Only suggest notes from the same top-level folder as the note you're writing " +
					"(e.g. writing in Chemie/ won't pull a Programmieren/ note).",
			)
			.addToggle((tg) =>
				tg.setValue(s.scopeToActiveFolder).onChange(async (v) => {
					s.scopeToActiveFolder = v;
					await this.plugin.savePluginData();
				}),
			);

		new Setting(containerEl)
			.setName("Include folders (whitelist)")
			.setDesc(
				"If set, ONLY these folders are indexed and suggested. One folder per line. Leave empty to index the whole vault.",
			)
			.addTextArea((t) => {
				t.setPlaceholder("Chemie\nMathematik")
					.setValue(s.includeFolders.join("\n"))
					.onChange(async (v) => {
						s.includeFolders = parseFolders(v);
						await this.plugin.savePluginData();
					});
				t.inputEl.rows = 3;
			});

		new Setting(containerEl)
			.setName("Exclude folders")
			.setDesc("Folders never indexed or suggested (e.g. daily notes, a scratch folder). One per line.")
			.addTextArea((t) => {
				t.setPlaceholder("Daily\nScratch\nFlashcards")
					.setValue(s.excludeFolders.join("\n"))
					.onChange(async (v) => {
						s.excludeFolders = parseFolders(v);
						await this.plugin.savePluginData();
					});
				t.inputEl.rows = 3;
			});

		new Setting(containerEl).setName("Live suggestions (while typing)").setHeading();

		new Setting(containerEl)
			.setName("Detect links while typing")
			.setDesc(
				"After you pause typing, Smart Link checks the current paragraph and shows a 🔗 " +
					"margin icon + status-bar hint when it finds related notes. Note: this makes a " +
					"Gemini API call on each pause, so it uses more quota than the manual command.",
			)
			.addToggle((tg) =>
				tg.setValue(s.liveDetection).onChange(async (v) => {
					s.liveDetection = v;
					await this.plugin.savePluginData();
					if (!v) this.plugin.liveSuggest.reset();
				}),
			);

		new Setting(containerEl)
			.setName("Typing pause before checking (ms)")
			.setDesc("How long to wait after you stop typing before running a check. Higher = fewer API calls.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.setValue(String(s.debounceMs)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 300 && n <= 10000) {
						s.debounceMs = n;
						await this.plugin.savePluginData();
					}
				});
			});

		new Setting(containerEl)
			.setName("Allow live detection on mobile")
			.setDesc(
				"Off by default — constant API calls while typing are heavier on battery/data on " +
					"phones/tablets. The manual \"Suggest links\" command still works regardless.",
			)
			.addToggle((tg) =>
				tg.setValue(s.liveDetectionOnMobile).onChange(async (v) => {
					s.liveDetectionOnMobile = v;
					await this.plugin.savePluginData();
					this.plugin.liveSuggest.reset();
				}),
			);

		new Setting(containerEl).setName("Index").setHeading();

		const status = this.plugin.index.size;
		const when = this.plugin.index.lastIndexed
			? new Date(this.plugin.index.lastIndexed).toLocaleString()
			: "never";
		new Setting(containerEl)
			.setName("Vault index")
			.setDesc(`${status} notes indexed. Last updated: ${when}. Changes are tracked automatically; rebuild if it ever drifts.`)
			.addButton((b) =>
				b.setButtonText("Rebuild index").onClick(async () => {
					b.setDisabled(true).setButtonText("Rebuilding…");
					await this.plugin.rebuildIndex();
					this.display();
				}),
			);
	}
}
