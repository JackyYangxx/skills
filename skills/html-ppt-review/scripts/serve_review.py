#!/usr/bin/env python3
"""Serve an HTML deck and persist review state to a local JSON file.

Usage:
    python3 serve_review.py --root /path/to/deck-dir --port 8765

Open:
    http://localhost:8765/<deck>.html

State:
    <root>/.review-state.json

Before `clear` or `archive` requests, the current annotations are written to:
    <root>/review-archive/annotations-YYYYMMDD-HHMMSS.md

This is a local-only helper. It has no authentication and must not be exposed
outside the machine.
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

API_PATH = "/api/review-state"


def read_state(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {"annotations": [], "edits": {}}
    if not isinstance(data, dict):
        return {"annotations": [], "edits": {}}
    annotations = data.get("annotations")
    edits = data.get("edits")
    return {
        "annotations": annotations if isinstance(annotations, list) else [],
        "edits": edits if isinstance(edits, dict) else {},
        "updatedAt": data.get("updatedAt"),
        "clearedAt": data.get("clearedAt"),
    }


def archive_state(state: dict, archive_dir: Path) -> str | None:
    annotations = state.get("annotations") or []
    if not annotations:
        return None

    archive_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = archive_dir / f"annotations-{stamp}.md"

    lines = [
        "# 批注批次",
        "",
        f"- 时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
        f"- 批注数：{len(annotations)}",
        "",
    ]
    current = None
    for item in sorted(annotations, key=lambda x: (int(x.get("slide", 0)), int(x.get("ts", 0)))):
        slide = int(item.get("slide", 0))
        if slide != current:
            current = slide
            title = item.get("title") or f"第 {slide + 1} 页"
            lines.extend(["", f"## 第 {slide + 1} 页 · {title}", ""])
        kind = item.get("type")
        comment = str(item.get("comment") or "").replace("\n", "\n> ")
        if kind == "page":
            lines.append(f"- **整页批注**：{comment}")
        else:
            quote = str(item.get("quote") or "")
            lines.append(f"- **“{quote}”**：{comment}")

    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(path)


def write_state(path: Path, data: dict) -> None:
    annotations = data.get("annotations")
    edits = data.get("edits")
    if not isinstance(annotations, list) or not isinstance(edits, dict):
        raise ValueError("annotations must be a list and edits must be an object")

    payload = {
        "annotations": annotations,
        "edits": edits,
        "updatedAt": data.get("updatedAt"),
        "clearedAt": data.get("clearedAt"),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".review-state-", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(tmp_name, path)
    finally:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass


def make_handler(root: Path, state_path: Path, archive_dir: Path):
    class ReviewHandler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def end_headers(self):
            clean = urlparse(self.path).path
            if clean == API_PATH or clean.endswith((".html", ".js", ".css")):
                self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def send_json(self, status: int, data: dict) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            clean = urlparse(self.path).path
            if clean == API_PATH:
                self.send_json(200, read_state(state_path))
                return
            if clean == "/.review-state.json" or clean.startswith("/review-archive/"):
                self.send_error(404)
                return
            super().do_GET()

        def do_POST(self):
            if urlparse(self.path).path != API_PATH:
                self.send_json(404, {"error": "not found"})
                return

            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self.send_json(400, {"error": "invalid content length"})
                return

            if length <= 0 or length > 8 * 1024 * 1024:
                self.send_json(400, {"error": "invalid body size"})
                return

            try:
                data = json.loads(self.rfile.read(length).decode("utf-8"))
                archived = None
                if data.get("clear") or data.get("archive"):
                    archived = archive_state(read_state(state_path), archive_dir)
                write_state(state_path, data)
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                self.send_json(400, {"error": str(exc)})
                return

            self.send_json(200, {"ok": True, "archived": archived, "updatedAt": data.get("updatedAt")})

        def log_message(self, fmt, *args):
            print("%s - %s" % (self.address_string(), fmt % args))

    return ReviewHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve an HTML deck with review-state persistence.")
    parser.add_argument("--root", default=".", help="Directory containing the deck (default: current directory)")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--state", default="", help="State JSON path (default: <root>/.review-state.json)")
    parser.add_argument("--archive", default="", help="Archive directory (default: <root>/review-archive)")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    state_path = Path(args.state).resolve() if args.state else root / ".review-state.json"
    archive_dir = Path(args.archive).resolve() if args.archive else root / "review-archive"

    handler = make_handler(root, state_path, archive_dir)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    print(f"Serving {root}")
    print(f"Open:  http://localhost:{args.port}/<deck>.html")
    print(f"State: {state_path}")
    print("Local only. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
