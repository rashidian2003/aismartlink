import { EditorView, gutter, GutterMarker } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";

/**
 * Effect that sets (or clears) the 1-based document line on which the live
 * suggestion margin icon should appear. The live engine dispatches this after a
 * debounced match; any document change clears it (the suggestion is now stale).
 */
export const setSuggestLine = StateEffect.define<number | null>();

const suggestLineField = StateField.define<number | null>({
	create: () => null,
	update(value, tr) {
		// Typing invalidates a stale marker — hide it until the next match.
		if (tr.docChanged) value = null;
		for (const e of tr.effects) if (e.is(setSuggestLine)) value = e.value;
		return value;
	},
});

class LinkGutterMarker extends GutterMarker {
	elementClass = "sml-gutter-icon";
	toDOM(): Node {
		const el = document.createElement("div");
		el.className = "sml-gutter-icon";
		el.setAttr("aria-label", "Smart Link suggestions — click to view");
		el.textContent = "🔗";
		return el;
	}
}
const linkMarker = new LinkGutterMarker();

/**
 * A CodeMirror gutter that shows a single, unobtrusive 🔗 icon in the left
 * margin next to the paragraph the user is writing when Smart Link has
 * suggestions for it. Clicking the icon calls `onClick` (opens the suggestion
 * list). The gutter takes no width while there is no marker.
 */
export function liveGutterExtension(onClick: () => void) {
	const g = gutter({
		class: "sml-gutter",
		lineMarker(view, line) {
			const target = view.state.field(suggestLineField, false);
			if (target == null) return null;
			const lineNo = view.state.doc.lineAt(line.from).number;
			return lineNo === target ? linkMarker : null;
		},
		domEventHandlers: {
			// mousedown (not click) so we act before the editor steals focus.
			mousedown: (view: EditorView, _line, event: Event) => {
				const target = view.state.field(suggestLineField, false);
				if (target == null) return false;
				event.preventDefault();
				onClick();
				return true;
			},
		},
	});
	return [suggestLineField, g];
}
