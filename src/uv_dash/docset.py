"""Read-only accessor for Dash-format Apple_API_Reference.docset.

Ported and extended from appleref-mcp (MIT License, Alexey Nazarov).
Reads directly from:
  Contents/Resources/optimizedIndex.dsidx   (SQLite search index)
  Contents/Resources/Documents/cache.db     (uuid -> (data_id, offset, length))
  Contents/Resources/Documents/fs/<data_id> (brotli-compressed DocC RenderJSON)
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sqlite3
import threading
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

LANG_PREFIX = {"swift": "ls", "objc": "lc"}
LANG_FRAGMENT = {
    "swift": "<dash_entry_language=swift>",
    "objc": "<dash_entry_language=occ>",
}


class DocsetNotFound(RuntimeError):
    """Raised when Apple_API_Reference.docset cannot be located."""


def _like_escape(s: str) -> str:
    return s.replace("!", "!!").replace("_", "!_").replace("%", "!%")


def find_docset(explicit: str | Path | None = None) -> Path:
    """Locate Apple_API_Reference.docset on disk."""
    candidates: list[Path] = []
    if explicit:
        p = Path(explicit).expanduser()
        candidates.extend([p, p / "Apple_API_Reference.docset"])

    env = os.environ.get("APPLEREF_DOCSET")
    if env:
        p = Path(env).expanduser()
        candidates.extend([p, p / "Apple_API_Reference.docset"])

    candidates += [
        Path.cwd() / "Apple_API_Reference.docset",
        Path.home()
        / "Library/Application Support/Dash/DocSets/Apple_API_Reference/Apple_API_Reference.docset",
        Path.home() / "Apple_API_Reference.docset",
        Path.home() / ".cache/appleref-mcp/Apple_API_Reference.docset",
    ]

    for c in candidates:
        if (c / "Contents/Resources/optimizedIndex.dsidx").is_file():
            return c.resolve()

    raise DocsetNotFound(
        "Could not find Apple_API_Reference.docset.\n"
        "Pass --docset /path/to/Apple_API_Reference.docset or set APPLEREF_DOCSET.\n"
        "Searched:\n" + "\n".join(f"  - {c}" for c in candidates)
    )


@dataclass(frozen=True)
class IndexHit:
    name: str
    type: str
    path: str
    request_key: str
    language: str
    title_description: str = ""

    @property
    def canonical_path(self) -> str:
        return "/" + self.request_key

    @property
    def framework(self) -> str | None:
        parts = self.request_key.split("/")
        if len(parts) >= 2 and parts[0] == "documentation":
            return parts[1]
        return None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "type": self.type,
            "request_key": self.request_key,
            "canonical_path": self.canonical_path,
            "language": self.language,
            "framework": self.framework,
            "title_description": self.title_description,
        }


def _parse_path(raw_path: str) -> tuple[str, str] | None:
    if "request_key=" not in raw_path:
        return None
    rk = raw_path.split("request_key=", 1)[1].split("#", 1)[0]
    if "&" in rk:
        rk = rk.split("&", 1)[0]
    if rk.startswith("ls/"):
        lang, canonical_rk = "swift", rk[3:]
    elif rk.startswith("lc/"):
        lang, canonical_rk = "objc", rk[3:]
    else:
        lang, canonical_rk = "swift", rk
    if "<dash_entry_language=swift>" in raw_path:
        lang = "swift"
    elif "<dash_entry_language=occ>" in raw_path:
        lang = "objc"
    return canonical_rk.rstrip("/"), lang


def _doc_uuid(request_key: str, language: str) -> str:
    canonical = "/" + request_key.strip("/")
    digest = hashlib.sha1(canonical.encode("utf-8")).digest()[:6]
    suffix = base64.urlsafe_b64encode(digest).decode().rstrip("=")
    return LANG_PREFIX[language] + suffix


@lru_cache(maxsize=12)
def _decompress_fs(fs_dir: Path, data_id: int) -> bytes | None:
    import brotli

    path = fs_dir / str(data_id)
    if not path.is_file():
        return None
    return brotli.decompress(path.read_bytes())


class Docset:
    """Thread-safe read-only accessor for Apple_API_Reference.docset."""

    def __init__(self, root: Path):
        self.root = root
        self.index_db = root / "Contents/Resources/optimizedIndex.dsidx"
        self.cache_db = root / "Contents/Resources/Documents/cache.db"
        self.fs_dir = root / "Contents/Resources/Documents/fs"
        if not self.index_db.is_file():
            raise DocsetNotFound(f"Missing optimizedIndex.dsidx in {root}")
        if not self.cache_db.is_file():
            raise DocsetNotFound(f"Missing cache.db in {root}")
        if not self.fs_dir.is_dir():
            raise DocsetNotFound(f"Missing fs/ in {root}")

        self._local = threading.local()
        self._info_cache: dict[str, Any] | None = None
        self._frameworks_cache: dict[str, list[dict[str, Any]]] = {}
        self._types_cache: list[dict[str, Any]] | None = None

    def _index_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "index_conn", None)
        if conn is None:
            conn = sqlite3.connect(f"file:{self.index_db}?mode=ro", uri=True)
            self._local.index_conn = conn
        return conn

    def _cache_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "cache_conn", None)
        if conn is None:
            conn = sqlite3.connect(f"file:{self.cache_db}?mode=ro", uri=True)
            self._local.cache_conn = conn
        return conn

    # -------------------------------------------------------------- metadata
    def info(self) -> dict[str, Any]:
        if self._info_cache is not None:
            return self._info_cache
        con = self._index_conn()
        total_symbols = con.execute("SELECT COUNT(*) FROM searchIndex").fetchone()[0]
        frameworks_swift = self.list_frameworks(language="swift")
        types = self.list_types()
        self._info_cache = {
            "name": self.root.name,
            "path": str(self.root),
            "total_symbols": total_symbols,
            "framework_count": len(frameworks_swift),
            "types": types,
        }
        return self._info_cache

    def list_types(self) -> list[dict[str, Any]]:
        if self._types_cache is not None:
            return self._types_cache
        con = self._index_conn()
        rows = con.execute(
            "SELECT type, COUNT(*) AS cnt FROM searchIndex GROUP BY type ORDER BY cnt DESC"
        ).fetchall()
        self._types_cache = [{"type": t, "count": c} for t, c in rows]
        return self._types_cache

    def list_frameworks(
        self,
        *,
        language: str = "swift",
        query: str | None = None,
    ) -> list[dict[str, Any]]:
        if language not in LANG_PREFIX:
            language = "swift"
        if language not in self._frameworks_cache:
            lang_frag = LANG_FRAGMENT[language]
            con = self._index_conn()
            rows = con.execute(
                """
                SELECT name, path, COALESCE(titleDescription, '')
                FROM searchIndex
                WHERE type = 'Framework' AND instr(path, ?) > 0
                ORDER BY lower(name), name
                """,
                (lang_frag,),
            ).fetchall()
            seen: set[str] = set()
            items: list[dict[str, Any]] = []
            for name, path, desc in rows:
                parsed = _parse_path(path)
                if not parsed:
                    continue
                rk, lang = parsed
                if lang != language or rk in seen:
                    continue
                seen.add(rk)
                slug = rk.split("/", 1)[1] if "/" in rk else rk
                items.append(
                    {
                        "name": name,
                        "slug": slug,
                        "request_key": rk,
                        "canonical_path": "/" + rk,
                        "language": lang,
                        "title_description": desc,
                    }
                )
            self._frameworks_cache[language] = items

        items = self._frameworks_cache[language]
        if query:
            ql = query.strip().lower()
            items = [
                fw
                for fw in items
                if ql in fw["name"].lower() or ql in fw["slug"].lower()
            ]
        return items

    # ---------------------------------------------------------------- search
    def search(
        self,
        query: str,
        *,
        language: str = "swift",
        framework: str | None = None,
        type: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        if language not in LANG_PREFIX:
            raise ValueError(f"language must be 'swift' or 'objc', got {language!r}")
        limit = max(1, min(200, limit))
        lang_frag = LANG_FRAGMENT[language]

        q_low = q.lower()
        q_esc = _like_escape(q)
        like_prefix = q_esc + "%"
        like_any = "%" + q_esc + "%"

        where = ["instr(path, :lang_frag) > 0"]
        bind: dict[str, Any] = {"lang_frag": lang_frag}

        if framework:
            fw_slug = framework.strip().lower().strip("/")
            where.append(
                "(path LIKE :fw_sub ESCAPE '!' OR path LIKE :fw_root ESCAPE '!')"
            )
            bind["fw_sub"] = f"%/documentation/{_like_escape(fw_slug)}/%"
            bind["fw_root"] = f"%/documentation/{_like_escape(fw_slug)}#%"
        if type:
            where.append("type = :typ")
            bind["typ"] = type

        where.append(
            "("
            "  name = :q"
            "  OR name LIKE :prefix ESCAPE '!' COLLATE NOCASE"
            "  OR name LIKE :contains ESCAPE '!' COLLATE NOCASE"
            "  OR instr(lower(path), :qlow) > 0"
            ")"
        )
        bind |= {
            "q": q,
            "qlow": q_low,
            "prefix": like_prefix,
            "contains": like_any,
            "lim": limit * 4,
        }

        sql = f"""
            SELECT name, type, path, COALESCE(titleDescription, ''),
                CASE
                    WHEN name = :q THEN 0
                    WHEN lower(name) = :qlow THEN 1
                    WHEN name LIKE :prefix ESCAPE '!' COLLATE NOCASE THEN 2
                    WHEN name LIKE :contains ESCAPE '!' COLLATE NOCASE THEN 3
                    ELSE 4
                END AS score
            FROM searchIndex
            WHERE {' AND '.join(where)}
            ORDER BY score, length(name), lower(name), name
            LIMIT :lim
        """

        seen: set[tuple[str, str]] = set()
        hits: list[dict[str, Any]] = []
        con = self._index_conn()
        for name, typ, path, desc, _score in con.execute(sql, bind):
            parsed = _parse_path(path)
            if parsed is None:
                continue
            rk, lang = parsed
            if lang != language:
                continue
            key = (rk, lang)
            if key in seen:
                continue
            seen.add(key)
            hits.append(
                IndexHit(
                    name=name,
                    type=typ,
                    path=path,
                    request_key=rk,
                    language=lang,
                    title_description=desc,
                ).to_dict()
            )
            if len(hits) >= limit:
                break
        return hits

    def browse_framework_symbols(
        self,
        framework: str,
        *,
        language: str = "swift",
        type: str | None = None,
        query: str | None = None,
        limit: int = 80,
        offset: int = 0,
    ) -> dict[str, Any]:
        if language not in LANG_PREFIX:
            language = "swift"
        fw_slug = framework.strip().lower().strip("/")
        limit = max(1, min(300, limit))
        offset = max(0, offset)

        lang_frag = LANG_FRAGMENT[language]
        where = [
            "instr(path, :lang_frag) > 0",
            "path LIKE :fw_sub ESCAPE '!'",
        ]
        bind: dict[str, Any] = {
            "lang_frag": lang_frag,
            "fw_sub": f"%/documentation/{_like_escape(fw_slug)}/%",
        }
        if type:
            where.append("type = :typ")
            bind["typ"] = type
        if query and query.strip():
            q_esc = _like_escape(query.strip())
            where.append("name LIKE :qpat ESCAPE '!' COLLATE NOCASE")
            bind["qpat"] = f"%{q_esc}%"

        con = self._index_conn()
        type_rows = con.execute(
            f"""
            SELECT type, COUNT(*) AS cnt
            FROM searchIndex
            WHERE instr(path, :lang_frag) > 0 AND path LIKE :fw_sub ESCAPE '!'
            GROUP BY type
            ORDER BY cnt DESC
            """,
            {"lang_frag": lang_frag, "fw_sub": bind["fw_sub"]},
        ).fetchall()

        bind_list = dict(bind, lim=limit * 2, off=offset)
        rows = con.execute(
            f"""
            SELECT name, type, path, COALESCE(titleDescription, '')
            FROM searchIndex
            WHERE {' AND '.join(where)}
            ORDER BY lower(name), name
            LIMIT :lim OFFSET :off
            """,
            bind_list,
        ).fetchall()

        seen: set[str] = set()
        items: list[dict[str, Any]] = []
        for name, typ, path, desc in rows:
            parsed = _parse_path(path)
            if not parsed:
                continue
            rk, lang = parsed
            if lang != language or rk in seen:
                continue
            seen.add(rk)
            items.append(
                IndexHit(
                    name=name,
                    type=typ,
                    path=path,
                    request_key=rk,
                    language=lang,
                    title_description=desc,
                ).to_dict()
            )
            if len(items) >= limit:
                break

        return {
            "framework": fw_slug,
            "language": language,
            "types": [{"type": t, "count": c} for t, c in type_rows],
            "items": items,
            "offset": offset,
            "limit": limit,
            "has_more": len(rows) > len(items),
        }

    # --------------------------------------------------------------- content
    def has_doc(self, request_key: str, language: str) -> bool:
        uuid = _doc_uuid(request_key, language)
        con = self._cache_conn()
        row = con.execute(
            "SELECT 1 FROM refs WHERE uuid = ? LIMIT 1", (uuid,)
        ).fetchone()
        return row is not None

    def fetch_by_request_key(
        self, request_key: str, *, language: str = "swift"
    ) -> dict[str, Any] | None:
        if language not in LANG_PREFIX:
            raise ValueError(f"language must be 'swift' or 'objc', got {language!r}")
        uuid = _doc_uuid(request_key, language)
        con = self._cache_conn()
        row = con.execute(
            "SELECT data_id, offset, length FROM refs WHERE uuid = ?",
            (uuid,),
        ).fetchone()
        if row is None:
            return None
        data_id, offset, length = row
        decompressed = _decompress_fs(self.fs_dir, data_id)
        if decompressed is None:
            return None
        chunk = decompressed[offset : offset + length]
        try:
            return json.loads(chunk)
        except json.JSONDecodeError:
            return None

    def get_doc_payload(
        self, raw_path: str, *, language: str = "swift"
    ) -> dict[str, Any] | None:
        rk = raw_path.strip().strip("/")
        if not rk:
            return None
        if language not in LANG_PREFIX:
            language = "swift"

        actual_lang = language
        fallback_from: str | None = None
        doc = self.fetch_by_request_key(rk, language=language)
        if doc is None:
            other = "objc" if language == "swift" else "swift"
            alt = self.fetch_by_request_key(rk, language=other)
            if alt is None:
                return None
            doc = alt
            actual_lang = other
            fallback_from = language

        available_languages = [
            lang for lang in ("swift", "objc") if self.has_doc(rk, lang)
        ]

        # Build lightweight breadcrumbs from canonical path segments
        parts = rk.split("/")
        breadcrumbs: list[dict[str, str]] = []
        if len(parts) >= 2 and parts[0] == "documentation":
            accum = ["documentation"]
            for seg in parts[1:]:
                accum.append(seg)
                seg_path = "/" + "/".join(accum)
                breadcrumbs.append({"label": seg, "path": seg_path})

        # Improve framework breadcrumb casing if known
        if breadcrumbs:
            fw_slug = breadcrumbs[0]["label"].lower()
            for fw in self.list_frameworks(language=actual_lang):
                if fw["slug"].lower() == fw_slug:
                    breadcrumbs[0]["label"] = fw["name"]
                    break

        return {
            "request_key": rk,
            "canonical_path": "/" + rk,
            "language": actual_lang,
            "requested_language": language,
            "fallback_from": fallback_from,
            "available_languages": available_languages,
            "breadcrumbs": breadcrumbs,
            "doc": doc,
        }
