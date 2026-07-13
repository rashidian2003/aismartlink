import { App, Editor, TFile } from "obsidian";

/** Set of vault paths the given note already links to (resolved links). */
export function existingLinkTargets(app: App, file: TFile): Set<string> {
	const resolved = app.metadataCache.resolvedLinks[file.path] ?? {};
	return new Set(Object.keys(resolved));
}

/**
 * The correct link text for `targetPath` when linked from `sourcePath` —
 * Obsidian's shortest unambiguous form (bare basename when unique, otherwise a
 * path). Returned WITHOUT the surrounding [[ ]].
 */
export function linkTextFor(app: App, targetPath: string, sourcePath: string): string {
	const target = app.vault.getAbstractFileByPath(targetPath);
	if (target instanceof TFile) {
		return app.metadataCache.fileToLinktext(target, sourcePath, false);
	}
	// Fallback: basename without extension.
	const base = targetPath.split("/").pop() ?? targetPath;
	return base.replace(/\.md$/, "");
}

/**
 * Insert `[[linktext]]` at the editor's cursor. If there's a non-empty
 * selection, wrap it as an alias: `[[linktext|selection]]`. Returns the text
 * that was inserted.
 */
export function insertLinkAtCursor(
	app: App,
	editor: Editor,
	targetPath: string,
	sourcePath: string,
): string {
	const linktext = linkTextFor(app, targetPath, sourcePath);
	const selection = editor.getSelection();
	const snippet = selection ? `[[${linktext}|${selection}]]` : `[[${linktext}]]`;
	editor.replaceSelection(snippet);
	return snippet;
}
