# Customisation and troubleshooting

## Slide detection

The layer needs to know which elements are slides, so it can anchor annotations and scope edits. It tries these selectors in order and picks the first that returns more than one element:

1. `--slide-selector` from the CLI
2. `#deck > .slide`
3. `.deck > .slide`
4. `.slides > .slide`
5. `.slider > .slide`
6. `section.slide`
7. `[data-slide]`
8. `main > section` / `body > section`

Elements inside `#review-layer-ui` and `#overview` (the usual ESC index clone container) are excluded.

If the deck uses a different structure, inspect it and pass the selector:

```bash
python3 scripts/inject_review.py deck.html --slide-selector '.ppt-page'
```

Avoid selectors that also match ESC-overview clones. If clones live outside `#overview`, use a direct-child selector such as `#stage > .ppt-page`.

## Current slide detection

`currentIndex()` uses the first reliable source:

1. `window.__currentSlideIndex`, if the deck exposes it.
2. A slide with `is-active`, `active`, `current`, `visible`, or `show`.
3. A slide with `aria-hidden="false"`.
4. The slide whose bounding box centre is nearest the viewport centre.

If a deck keeps all slides stacked at the same coordinates, the last fallback can be ambiguous. Expose the index from the deck:

```js
window.__currentSlideIndex = index;
```

or set a global navigation function and tell the injector about it:

```bash
python3 scripts/inject_review.py deck.html --goto-slide goToSlide
```

`gotoSlide()` tries, in order: the configured function, `window.go`, `goTo`, `goToSlide`, `showSlide`, `setSlide`, then `scrollIntoView`. If a deck keeps navigation in module scope, expose it on `window` for “定位” to work:

```js
window.__reviewGoto = go;
```

and inject with `--goto-slide __reviewGoto`.

## Config object

The injector writes this before the layer script:

```html
<script id="review-layer-config">window.HTML_PPT_REVIEW = {
  "slideSelector": "",
  "gotoSlide": "",
  "storagePrefix": "html-ppt-review-v1",
  "stateEndpoint": "/api/review-state"
};</script>
```

| Key | Meaning |
|---|---|
| `slideSelector` | CSS selector for slide elements; empty = auto-detect |
| `gotoSlide` | Name of a global function taking a zero-based slide index |
| `storagePrefix` | Prefix for localStorage keys; useful when several decks share a pathname or you want a fresh annotation set |
| `stateEndpoint` | Review API endpoint; `""` disables server sync |

To edit it after injection, change the JSON in `#review-layer-config`. To change options at injection time, use the CLI flags.

## CSS tokens

At the top of `assets/review-layer.css`:

```css
--rv-ink: #0a1f3d;
--rv-blue: #1d4ed8;
--rv-grey: #44546a;
--rv-muted: #8898aa;
--rv-line: #d8dee8;
--rv-paper: #ffffff;
--rv-soft: #f7f8fa;
--rv-mono: ...
--rv-sans: ...
```

The toolbar and popover inherit these. The default palette is the 靛蓝瓷/navy deck used in this project; change the tokens to match a different deck. Keep contrast: toolbar buttons are 11px mono, so do not lower the ink contrast.

## UI labels

All labels are in `assets/review-layer.html` and in a few strings inside `assets/review-layer.js` (toasts, export headings). Common changes:

- 批注 / 编辑 / 保存 / 导出 / 投影
- 划词批注 / 整页批注
- 字号 / 颜色 / 重置块 / 完成
- 导出批注 / 重置本页 / 重置全部

If the deck is in English, change these labels and the `title` attributes; the storage format is language-neutral.

## State shape

```json
{
  "annotations": [
    {
      "id": "abc123",
      "slide": 3,
      "title": "Slide title",
      "type": "selection",
      "quote": "selected text",
      "start": 120,
      "end": 150,
      "prefix": "text before",
      "suffix": "text after",
      "comment": "change this to...",
      "ts": 1760000000000
    }
  ],
  "edits": {
    "s3-b2": {
      "id": "s3-b2",
      "slide": 3,
      "html": "new HTML",
      "text": "new text",
      "originalHtml": "old HTML",
      "originalText": "old text",
      "sizeLevel": "1.2",
      "color": "#0a1f3d",
      "bold": false,
      "ts": 1760000000000
    }
  },
  "updatedAt": 1760000000000,
  "clearedAt": 0
}
```

Merge rules:

- annotations: union by `id`; newer `ts` wins; records at or before `clearedAt` are dropped.
- edits: per block id; newer `ts` wins; records at or before `clearedAt` are dropped.

This is why a reset does not resurrect old notes from another tab.

## Archive behaviour

`serve_review.py` archives before a request carrying `clear: true` or `archive: true`. The archive file is Markdown, grouped by slide, with the quote (or 整页批注) and comment. It is written to `<root>/review-archive/annotations-YYYYMMDD-HHMMSS.md`.

If you clear state through the API, the same archive happens. If you edit `.review-state.json` by hand, back it up first.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Toolbar missing | Script injected after a JS error, or deck's CSP blocks inline script | Check console; add nonce/hash or serve a relaxed review copy |
| Selecting text does nothing | Deck is in edit mode, or selection is outside a detected `.slide`, or another layer calls `preventDefault` on mouseup | Exit edit mode (完成/Esc); check slide selector; test selection in the browser console |
| Space/arrows flip slides while typing | Deck listens in capture phase and ignores the layer's `stopPropagation` | Add a guard in the deck handler: ignore events whose target is inside `#review-layer-ui` or is contenteditable/input/textarea |
| Sidebar wheel flips pages | Wheel/touch capture guard missing | Keep the `#review-layer-ui` wheel/touch `stopPropagation` block in `review-layer.js` |
| Annotations reappear after clear | Stale localStorage from a tab that still has old state | The client filters by `clearedAt`; make sure the server state has a newer `clearedAt`, then reload the stale tab |
| Edits land on the wrong page after reordering | Block ids are positional | Bake the edits into the source, then reset with `clearedAt` before reordering/deleting pages |
| Fullscreen does nothing | Browser/iframe blocks the Fullscreen API | The fallback hides the toolbar and shows 退出投影; open the deck directly in Chrome/Safari for real fullscreen |
| Annotations vanish after renaming/moving the file | Keys are scoped by `location.pathname` | Export annotations/HTML before moving, or set a fixed `storagePrefix` and serve from a stable path |
| Server sync fails silently | Deck is on `file://` or `stateEndpoint` is wrong | Serve over HTTP; check `/api/review-state`; set `stateEndpoint` to the server's API path |

## Updating a deck that already has the layer

Do not inject a second copy. Keep a clean source (for example `deck.before-review.html`) and a build step:

```bash
cp deck.before-review.html deck.html
python3 scripts/inject_review.py deck.html --in-place
```

If the user made inline edits they want to keep, export the modified HTML from the layer first. That export contains the edited text with the review UI removed, and can become the new clean source.
