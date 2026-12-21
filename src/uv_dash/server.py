"""Local HTTP server for the Dash-style DocSets Viewer."""

from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import threading
import webbrowser
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .docset import Docset, DocsetNotFound, find_docset

STATIC_DIR = Path(__file__).parent / "static"


class ViewerHandler(BaseHTTPRequestHandler):
    """Serves the viewer SPA and read-only JSON API backed by Docset."""

    server_version = "uv-dash/0.1"

    def __init__(self, *args: Any, docset: Docset, **kwargs: Any):
        self.docset = docset
        super().__init__(*args, **kwargs)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep stdout clean; emit concise request logs only on errors unless needed.
        if args and str(args[1]).startswith(("4", "5")):
            sys.stderr.write(f"[uv-dash] {self.address_string()} - {format % args}\n")

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _send_error_json(self, message: str, status: int) -> None:
        self._send_json({"error": message}, status=status)

    def _serve_static(self, rel_path: str) -> None:
        target = (STATIC_DIR / rel_path).resolve()
        static_root = STATIC_DIR.resolve()
        if not target.is_relative_to(static_root) or not target.is_file():
            self._send_error_json("Not found", HTTPStatus.NOT_FOUND)
            return
        mime, _ = mimetypes.guess_type(target.name)
        if not mime:
            mime = "application/octet-stream"
        if mime.startswith(("text/", "application/javascript")):
            mime += "; charset=utf-8"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        def param(name: str, default: str = "") -> str:
            vals = qs.get(name)
            return vals[0] if vals else default

        try:
            if path == "/" or path == "/index.html":
                self._serve_static("index.html")
                return
            if path.startswith("/static/"):
                self._serve_static(path[len("/static/") :])
                return
            if path == "/favicon.ico":
                self.send_response(HTTPStatus.NO_CONTENT)
                self.end_headers()
                return

            if path == "/api/info":
                self._send_json(self.docset.info())
                return

            if path == "/api/types":
                self._send_json({"types": self.docset.list_types()})
                return

            if path == "/api/frameworks":
                language = param("language", "swift")
                query = param("q") or None
                items = self.docset.list_frameworks(language=language, query=query)
                self._send_json({"language": language, "frameworks": items})
                return

            if path == "/api/search":
                query = param("q")
                language = param("language", "swift")
                framework = param("framework") or None
                typ = param("type") or None
                try:
                    limit = int(param("limit", "60"))
                except ValueError:
                    limit = 60
                results = self.docset.search(
                    query,
                    language=language,
                    framework=framework,
                    type=typ,
                    limit=limit,
                )
                self._send_json(
                    {
                        "query": query,
                        "language": language,
                        "framework": framework,
                        "type": typ,
                        "results": results,
                    }
                )
                return

            if path == "/api/framework-symbols":
                framework = param("framework")
                if not framework:
                    self._send_error_json(
                        "Missing required 'framework' parameter",
                        HTTPStatus.BAD_REQUEST,
                    )
                    return
                language = param("language", "swift")
                typ = param("type") or None
                query = param("q") or None
                try:
                    limit = int(param("limit", "100"))
                    offset = int(param("offset", "0"))
                except ValueError:
                    limit, offset = 100, 0
                payload = self.docset.browse_framework_symbols(
                    framework,
                    language=language,
                    type=typ,
                    query=query,
                    limit=limit,
                    offset=offset,
                )
                self._send_json(payload)
                return

            if path == "/api/doc":
                doc_path = param("path")
                if not doc_path:
                    self._send_error_json(
                        "Missing required 'path' parameter", HTTPStatus.BAD_REQUEST
                    )
                    return
                language = param("language", "swift")
                payload = self.docset.get_doc_payload(doc_path, language=language)
                if payload is None:
                    self._send_error_json(
                        f"Documentation not found for {doc_path!r}",
                        HTTPStatus.NOT_FOUND,
                    )
                    return
                self._send_json(payload)
                return

            self._send_error_json("Not found", HTTPStatus.NOT_FOUND)
        except Exception as exc:  # noqa: BLE001
            self._send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)


def run_server(
    *,
    docset_path: str | None = None,
    host: str = "127.0.0.1",
    port: int | None = 8765,
    open_browser: bool = True,
) -> None:
    try:
        root = find_docset(docset_path)
        docset = Docset(root)
    except DocsetNotFound as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)

    handler = partial(ViewerHandler, docset=docset)
    bind_port = 8765 if port is None else port
    try:
        httpd = ThreadingHTTPServer((host, bind_port), handler)
    except OSError:
        if port is not None:
            raise
        httpd = ThreadingHTTPServer((host, 0), handler)

    actual_host, actual_port = httpd.server_address[:2]
    url = f"http://{actual_host}:{actual_port}/"
    print(f"uv-dash DocSets Viewer running at {url}")
    print(f"Docset: {root}")
    print("Press Ctrl+C to stop.")

    if open_browser:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        httpd.server_close()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="uv-dash",
        description="Dash-style offline viewer for Apple_API_Reference.docset",
    )
    parser.add_argument(
        "--docset",
        help="Path to Apple_API_Reference.docset (or its parent directory)",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Host interface to bind (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="Port to bind (default: 8765, auto-selects if busy)",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not automatically open the browser",
    )
    args = parser.parse_args(argv)
    run_server(
        docset_path=args.docset,
        host=args.host,
        port=args.port,
        open_browser=not args.no_browser,
    )
