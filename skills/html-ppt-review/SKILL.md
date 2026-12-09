---
name: html-ppt-review
description: Add a self-contained review layer to any static HTML presentation so the deck can be annotated, edited in place, and presented fullscreen. Use this whenever an HTML PPT/deck needs review, comments, inline text changes, font-size/colour tweaks, or a presentation mode — especially after generating a deck with html-ppt, guizang-ppt-skill, or any slide template, and the user says they want to “改一下”“批注”“标一下”“调字号”“加个播放/投影”“生成后还要改”. Also use when a generated deck is hard to revise because the user would otherwise have to edit the HTML source by hand.
---

# HTML PPT Review

Add a self-contained review layer to a static HTML deck. The layer does not depend on a framework or CDN; it injects one `<style>` and one UI + `<script>` block into the deck file.

Capabilities:

- **划词批注** — select text, write a comment, highlight it, list it in a sidebar.
- **直接改字** — click 编辑, click any text block, type. The edit toolbar can change font size (小/中/大/特大), colour, and bold. The toolbar is draggable so it does not cover the page.
- **保存** — `⌘S` / `Ctrl+S`, or the 保存 button. State goes to `localStorage`; if `serve_review.py` is running, it also syncs to a JSON file.
- **投影** — fullscreen and hide the review toolbar. `Esc` exits. If a browser blocks the Fullscreen API, it still hides the toolbar and shows a small 退出投影 button.
- **导出** — modified HTML, a Markdown change log, or a Markdown annotation list.
- **归档** — the optional server writes the current annotations to `review-archive/annotations-*.md` before a clear/reset.

## When to use

Use after an HTML deck already exists and the user wants to revise it visually rather than edit source. Typical triggers:

- “这是用 html-ppt 生成的，帮我加上批注/编辑能力”
- “生成后我还要改，别每次让你改源码”
- “我想在页面上直接改字、调字号”
- “加一个全屏播放/投影按钮”

Do not use for Word/PDF documents — use the docx/pdf skills. For a plain long-form HTML article, `html-annotator` may be a better fit; this skill is for slide decks and adds inline editing and presentation on top.

## Workflow

### 1. Inspect the deck

Find the deck HTML and check how slides are represented. Read the first ~200 lines and search for the slide container and navigation:

```bash
grep -nE 'class="[^"]*slide|function go|goTo|currentSlide|__currentSlideIndex' deck.html | head -40
```

The layer auto-detects common structures:

```
#deck > .slide
.deck > .slide
.slides > .slide
.slider > .slide
section.slide
[data-slide]
main > section / body > section
```

If the deck uses something else, pass `--slide-selector`. If navigation is a global function, pass `--goto-slide` (for example `go` or `goToSlide`).

### 2. Inject

Default is non-destructive and writes `deck.review.html`:

```bash
python3 scripts/inject_review.py deck.html
```

Useful flags:

```bash
# custom output
python3 scripts/inject_review.py deck.html -o review/deck.html

# unusual slide markup / navigation
python3 scripts/inject_review.py deck.html \
  --slide-selector '.my-slide' \
  --goto-slide goToSlide

# localStorage only, no server
python3 scripts/inject_review.py deck.html --no-server

# overwrite the input (creates deck.html.bak)
python3 scripts/inject_review.py deck.html --in-place
```

The script refuses to inject twice if it finds `id="review-layer-ui"`. Regenerate from the clean deck instead of layering twice.

### 3. Serve and verify

Serve over HTTP so localStorage is stable and server sync can work:

```bash
python3 scripts/serve_review.py --root /path/to/deck-dir --port 8765
```

Open `http://localhost:8765/deck.review.html`. Verify:

- toolbar appears at the top; hovering reveals it;
- selecting body text shows the 划词批注 popover;
- saving a comment adds a highlight and a sidebar item;
- reload keeps the comment;
- 编辑 makes text editable; typing Space/arrow keys does not flip slides;
- 投影 hides the toolbar and `Esc` exits;
- console has no errors.

If the deck is opened via `file://`, localStorage may be isolated or blocked. Prefer the local server.

### 4. Tell the user the controls

- 批注: select text → write → 保存. 整页批注 is in the sidebar.
- 编辑: click 编辑 → click any text → change it. Toolbar: 字号 / 颜色 / B / 重置块 / 完成. Drag the `⠿` handle to move the toolbar.
- 保存: `⌘S` / `Ctrl+S` or the 保存 button.
- 投影: fullscreen, toolbar hidden; `Esc` exits.
- 导出: modified HTML / change log / annotation list.

## Persistence and archives

`localStorage` keys are scoped by page path:

```
html-ppt-review-v1-annotations::<pathname>
html-ppt-review-v1-edits::<pathname>
html-ppt-review-v1-editbar-pos
```

Renaming or moving the HTML file starts a new annotation set. Export JSON/Markdown before moving if the comments matter.

With `serve_review.py`, state lives in `<root>/.review-state.json` and syncs through `GET/POST /api/review-state`. The client merges by `id + ts`, so two tabs do not overwrite each other. A `clearedAt` timestamp acts as a tombstone: annotations and edits older than the clear are filtered out on load, so deleted notes do not come back from stale localStorage.

Before `clear` or `reset-all`, the server writes the current annotations to:

```
<root>/review-archive/annotations-YYYYMMDD-HHMMSS.md
```

The server is local-only and has no authentication. Do not expose it outside the machine.

## Important gotchas

- **Typing must not navigate.** The review script stops `keydown` propagation for `INPUT`/`TEXTAREA`/contenteditable. If a deck uses its own capture-phase key handler, test typing in an annotation and in an edited block; if Space flips the page, the deck handler is winning and needs to ignore events from `#review-layer-ui`.
- **Sidebar wheel must not flip pages.** Wheel/touch events inside `#review-layer-ui` are stopped in the capture phase. Keep that guard if you edit the CSS/JS.
- **Structural edits invalidate block ids.** Edits are keyed by `s<slide>-b<n>`. If you delete or reorder pages after the user has edited, old edit records can land on a different block. Bake the edits into the source first (导出改动清单 or read the state), then clear with `clearedAt`, before changing page order.
- **Re-injection is not supported.** If the deck already has the layer, rebuild from the clean file. Keep a clean `*.before-review.html` if the user iterates a lot.
- **Fullscreen can be blocked** in embedded previews/iframes. The fallback still hides the toolbar and exposes 退出投影.
- **CSP:** the layer uses inline `<style>`/`<script>`. If the deck has a strict Content-Security-Policy, add a nonce/hash or relax the policy for the review copy.
- **SVG text** can be annotated, but not edited by the block editor. That is deliberate: diagram labels are edited in source.

## Customising

The injector writes a config object before the layer script:

```html
<script id="review-layer-config">window.HTML_PPT_REVIEW = {...};</script>
```

Supported keys:

```js
{
  slideSelector: '',                       // CSS selector for slides; empty = auto
  gotoSlide: '',                           // global function name, e.g. 'go'
  storagePrefix: 'html-ppt-review-v1',     // change to isolate annotation sets
  stateEndpoint: '/api/review-state'       // '' disables server sync
}
```

Visual tokens live at the top of `assets/review-layer.css` (`--rv-*`). UI labels live in `assets/review-layer.html`. See `references/customization.md` for selector strategy, CSP notes, and how to change labels/colours.

## Files

| Path | Purpose |
|---|---|
| `scripts/inject_review.py` | Inject CSS/UI/JS into a deck; non-destructive by default |
| `scripts/serve_review.py` | Local server with review-state JSON and Markdown archives |
| `assets/review-layer.css` | Toolbar, editbar, sidebar, popover, modal, highlights |
| `assets/review-layer.html` | Toolbar/sidebar/popover markup |
| `assets/review-layer.js` | Selection anchoring, editing, persistence, export, presentation |
| `references/customization.md` | Selectors, config, CSP, troubleshooting |

## Verification checklist

- [ ] `id="review-layer-style"` in `<head>`; `id="review-layer-ui"` and `id="review-layer-script"` before `</body>`.
- [ ] Toolbar appears; 批注 opens the sidebar.
- [ ] Selecting text shows the popover; saving persists after reload.
- [ ] 编辑 makes a text block contenteditable; Space/arrows do not navigate.
- [ ] Edit toolbar can be dragged and stays in the viewport.
- [ ] 投影 hides the toolbar; `Esc` or 退出投影 restores it.
- [ ] No console errors introduced by the layer.
