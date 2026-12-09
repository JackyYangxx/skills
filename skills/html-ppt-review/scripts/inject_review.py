#!/usr/bin/env python3
"""Inject the html-ppt-review layer into a static HTML presentation.

Usage:
    python3 inject_review.py deck.html
    # -> deck.review.html

    python3 inject_review.py deck.html -o review/deck.html
    python3 inject_review.py deck.html --in-place

The layer is self-contained (CSS + UI + JS, no CDN). It adds:
    - text-selection annotations with a sidebar and highlights
    - inline text editing (font size, colour, bold)
    - fullscreen presentation mode
    - Markdown / HTML export
    - optional sync with serve_review.py

If the deck uses an unusual slide structure, pass --slide-selector.
If navigation lives in a global function, pass --goto-slide.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

ASSETS = Path(__file__).resolve().parent.parent / "assets"
STYLE_MARKER = 'id="review-layer-style"'
SCRIPT_MARKER = 'id="review-layer-script"'
UI_MARKER = 'id="review-layer-ui"'


def read_asset(name: str) -> str:
    return (ASSETS / name).read_text(encoding="utf-8")


def inject_before(html: str, closing_tag: str, block: str) -> str | None:
    index = html.lower().rfind(closing_tag)
    if index < 0:
        return None
    return html[:index] + block + "\n" + html[index:]


def build_style() -> str:
    css = read_asset("review-layer.css")
    return f'<style {STYLE_MARKER}>\n{css}\n</style>'


def build_ui(config: dict) -> str:
    ui = read_asset("review-layer.html")
    js = read_asset("review-layer.js").replace("</script>", "<\\/script>")
    config_json = json.dumps(config, ensure_ascii=False, indent=2)
    return (
        f'{ui}\n'
        f'<script id="review-layer-config">window.HTML_PPT_REVIEW = {config_json};</script>\n'
        f'<script {SCRIPT_MARKER}>\n{js}\n</script>'
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Inject a review/edit/presentation layer into an HTML deck.")
    parser.add_argument("input", help="Input HTML deck")
    parser.add_argument("-o", "--output", default="", help="Output path (default: <name>.review.html)")
    parser.add_argument("--in-place", action="store_true", help="Overwrite the input file after writing a .bak backup")
    parser.add_argument("--slide-selector", default="", help="CSS selector for the slide elements (auto-detected when empty)")
    parser.add_argument("--goto-slide", default="", help="Name of the global navigation function, e.g. go or goToSlide")
    parser.add_argument("--storage-prefix", default="html-ppt-review-v1", help="localStorage key prefix")
    parser.add_argument("--state-endpoint", default="/api/review-state", help="Review-state API endpoint")
    parser.add_argument("--no-server", action="store_true", help="Disable server sync; use localStorage only")
    parser.add_argument("--force", action="store_true", help="Overwrite the output file if it exists")
    args = parser.parse_args()

    source = Path(args.input).expanduser().resolve()
    if not source.exists():
        print(f"Input not found: {source}", file=sys.stderr)
        return 1

    html = source.read_text(encoding="utf-8")
    if STYLE_MARKER in html or SCRIPT_MARKER in html or UI_MARKER in html:
        print(
            "This deck already contains a review layer. Regenerate from the clean deck instead of "
            "injecting twice.",
            file=sys.stderr,
        )
        return 2

    if args.in_place:
        target = source
    elif args.output:
        target = Path(args.output).expanduser().resolve()
    else:
        target = source.with_name(source.stem + ".review.html")

    if target.exists() and not args.force and target != source:
        print(f"Output exists: {target}. Use --force to overwrite.", file=sys.stderr)
        return 3

    config = {
        "slideSelector": args.slide_selector,
        "gotoSlide": args.goto_slide,
        "storagePrefix": args.storage_prefix,
        "stateEndpoint": "" if args.no_server else args.state_endpoint,
    }
    style = build_style()
    ui = build_ui(config)

    with_style = inject_before(html, "</head>", style)
    if with_style is None:
        with_style = style + "\n" + html

    updated = inject_before(with_style, "</body>", ui)
    if updated is None:
        updated = with_style + "\n" + ui

    target.parent.mkdir(parents=True, exist_ok=True)
    if target == source:
        backup = source.with_suffix(source.suffix + ".bak")
        if not backup.exists():
            shutil.copy2(source, backup)
            print(f"Backup: {backup}")
    target.write_text(updated, encoding="utf-8")

    rel = target
    print(f"Injected review layer -> {rel}")
    print("Next:")
    print(f"  python3 {Path(__file__).parent / 'serve_review.py'} --root {target.parent}")
    print(f"  open http://localhost:8765/{target.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
