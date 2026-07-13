# Smart Link

An Obsidian plugin that suggests `[[wikilinks]]` to your **existing notes** based on
what a note is actually *about* — using the Google Gemini API for genuine semantic
matching, not just literal title lookup.

Unlike Various Complement (literal title matching) or Smart Connections (a sidebar you
have to open), Smart Link reads the note you're working on, shortlists likely-related
notes from a local index, asks Gemini which ones you'd genuinely want to link, and lets
you insert the link with one click.

## Status

Built iteratively. Currently implemented:

- **Deliverable 1 — Vault index.** A lightweight, incremental index (title, headings,
  aliases, a short summary, and keywords for each note) stored in the plugin's
  `data.json` (never as vault-visible files). Only changed notes are re-processed
  (tracked by modification time), and the index stays current automatically as you
  add / edit / rename / delete notes.
- **Deliverable 2 — "Suggest links for current note".** A command (and ribbon icon)
  that matches the current note against the vault via a fast local pre-filter →
  Gemini, then shows the results with confidence and a one-line reason. One click
  inserts a `[[link]]` at your cursor; notes you already link to are marked
  "Already linked".
- **Deliverable 3 — live typing detection.** After you pause typing, Smart Link checks
  the paragraph you're in and, when it finds related notes, shows a non-intrusive
  **🔗 margin icon** next to that paragraph plus a **status-bar hint**. Clicking either
  opens the same suggestion list. Fully async (never lags the editor), discards
  responses for text you've already typed past, skips notes already linked in the
  paragraph, and is **off on mobile by default** (toggle in settings). Debounce and the
  master toggle live in settings.

Planned next: aggressive auto-insert mode (D5) and mobile tuning (D6). The data model
and settings already reserve space for these.

## How it works

1. **Index** — every markdown note is reduced to `{title, headings, aliases, summary,
   keywords}`. Cheap, local, and cached by mtime so re-indexing is incremental.
2. **Pre-filter** — for a query, a keyword-overlap scorer shortlists the top *N*
   candidates locally (title/alias hits weighted higher). This keeps each Gemini call
   small and cheap — and works even offline for narrowing.
3. **Match** — the query text + the shortlisted `{title — summary}` list go to Gemini,
   which returns `{title, confidence, reason}` for genuinely related notes only.
   Hallucinated titles (not in the shortlist) are discarded.

## Settings

- **Gemini API key & model** — same pattern as the other vault plugins.
- **Confidence threshold** — only surface suggestions at/above this certainty.
- **Max suggestions / shortlist size** — control eagerness and API-call size.
- **Restrict to the active note's folder** — e.g. writing in `Chemie/` won't pull a
  `Programmieren/` note.
- **Include / exclude folders** — whitelist the folders to index, or exclude daily
  notes / scratch folders entirely.
- **Rebuild index** — force a full reconcile if the index ever drifts.

## Build

```bash
npm install
npm run build     # type-check + production bundle → main.js
npm run dev       # watch mode
```

Then copy `main.js`, `manifest.json`, and `styles.css` into
`<vault>/.obsidian/plugins/smart-link/` and enable it in Community Plugins.

## Privacy

The note text you run matching on, plus the titles/summaries of shortlisted notes, are
sent to Google's Gemini API. Your API key is stored in plain text in this vault's
`data.json` — don't commit it or sync it to untrusted services.
