#!/usr/bin/env python3
from __future__ import annotations

"""
Idempotent Cloudflare D1 -> XINGYU Go + PostgreSQL 18 Migration Script.

Usage:
  1. Export production D1 from d:/ai/xingyu/site:
       npx wrangler d1 export xingyu-production-v2 --remote --output=../engine/scripts/d1-export.sql
  2. Run migration against local or remote Go engine:
       python migrate_d1_to_pg18.py --sql d1-export.sql --target https://api.zhangwansen.click \
         --email admin@xingyu.local --password "YOUR_PASSWORD"
"""

import argparse
import http.cookiejar
import json
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path


class EngineClient:
    def __init__(self, base_url: str):
        self.base_url = base_url.rstrip("/")
        self.session_token: str | None = None
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))

    def request(self, method: str, path: str, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.session_token:
            headers["Cookie"] = f"xingyu_session={self.session_token}"
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers=headers,
        )
        try:
            with self.opener.open(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            return err.code, {"error": raw}

    def login(self, email: str, password: str):
        status, data = self.request("POST", "/api/v1/auth/login", {"email": email, "password": password})
        if status != 200:
            raise RuntimeError(f"Login failed ({status}): {data}")
        self.session_token = data.get("session_token")
        return data


def load_json_dump(json_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    data = json.loads(Path(json_path).read_text(encoding="utf-8-sig"))
    for table_name, rows in data.items():
        if not isinstance(rows, list) or not rows:
            continue
        cols = list(rows[0].keys())
        col_defs = ", ".join(f'"{c}"' for c in cols)
        conn.execute(f'CREATE TABLE "{table_name}" ({col_defs})')
        placeholders = ", ".join("?" for _ in cols)
        for r in rows:
            vals = [r.get(c) for c in cols]
            conn.execute(f'INSERT INTO "{table_name}" ({col_defs}) VALUES ({placeholders})', vals)
    return conn


def load_sqlite(sql_path: str | None, sqlite_path: str | None, json_path: str | None = None) -> sqlite3.Connection:
    if json_path:
        return load_json_dump(json_path)
    if sqlite_path:
        conn = sqlite3.connect(sqlite_path)
        conn.row_factory = sqlite3.Row
        return conn
    assert sql_path is not None
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    sql_text = Path(sql_path).read_text(encoding="utf-8")
    # Strip Cloudflare D1 pragma/virtual FTS lines that may fail in plain sqlite3
    cleaned_lines = []
    for line in sql_text.splitlines():
        upper = line.strip().upper()
        if upper.startswith("PRAGMA ") or "USING FTS5" in upper or "POSTS_FTS" in upper:
            continue
        cleaned_lines.append(line)
    conn.executescript("\n".join(cleaned_lines))
    return conn


def table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone()
    return row is not None


def migrate(conn: sqlite3.Connection, client: EngineClient, handle: str, dry_run: bool):
    # 1. Site settings
    if table_exists(conn, "site_settings"):
        row = conn.execute("SELECT * FROM site_settings LIMIT 1").fetchone()
        if row:
            title = row["brand_name"] if "brand_name" in row.keys() else "XINGYU"
            subtitle = row["description"] if "description" in row.keys() else ""
            print(f"[site] title={title!r}")
            if not dry_run:
                client.request("PUT", f"/api/v1/sites/{handle}", {"title": title, "subtitle": subtitle})

    # 2. Content pages (about / connect)
    if table_exists(conn, "content_pages"):
        for row in conn.execute("SELECT slug, title, excerpt, content FROM content_pages"):
            print(f"[page] slug={row['slug']}")
            if not dry_run:
                client.request(
                    "PUT",
                    f"/api/v1/pages/{row['slug']}",
                    {
                        "title": row["title"] or row["slug"],
                        "subtitle": row["excerpt"] or "",
                        "content_markdown": row["content"] or "",
                    },
                )

    # 3. Categories
    cat_by_id: dict[int, str] = {}
    if table_exists(conn, "categories"):
        for row in conn.execute("SELECT id, name, slug, color FROM categories ORDER BY id"):
            cat_by_id[row["id"]] = row["name"]
            print(f"[category] {row['name']} ({row['slug']})")
            if not dry_run:
                client.request(
                    "POST",
                    "/api/v1/categories",
                    {"name": row["name"], "slug": row["slug"], "color": row["color"] or "#0071e3"},
                )

    # 4. Spaces (map old integer space_id -> new Go UUID)
    existing_spaces = {}
    default_workspace_id = None
    if not dry_run:
        _, sp_res = client.request("GET", "/api/v1/spaces")
        for sp in sp_res.get("spaces", []):
            existing_spaces[sp["name"]] = sp["id"]
            if not default_workspace_id and sp.get("workspace_id"):
                default_workspace_id = sp["workspace_id"]

    def ensure_space(name: str, slug: str = "", parent_space_id: str | None = None) -> str:
        key = f"{parent_space_id or ''}:{name}"
        if key in existing_spaces:
            return existing_spaces[key]
        if not parent_space_id and name in existing_spaces:
            return existing_spaces[name]
        if dry_run:
            existing_spaces[key] = f"dry-{name}"
            return existing_spaces[key]
        safe_slug = slug or f"sp-{abs(hash(name)) % 1000000}"
        payload = {"name": name, "slug": safe_slug}
        if default_workspace_id:
            payload["workspace_id"] = default_workspace_id
        if parent_space_id:
            payload["parent_space_id"] = parent_space_id
        st, created = client.request("POST", "/api/v1/spaces", payload)
        if st not in (200, 201):
            raise RuntimeError(f"Failed creating space {name}: {created}")
        existing_spaces[key] = created["id"]
        if not parent_space_id:
            existing_spaces[name] = created["id"]
        return created["id"]

    blog_space_id = ensure_space("Public blog", "public-blog")
    space_id_map: dict[int, str] = {}
    if table_exists(conn, "spaces"):
        # Multi-pass topological insert so arbitrary nesting depth preserves parent_space_id
        pending = list(conn.execute("SELECT id, name, slug, parent_id FROM spaces ORDER BY parent_id NULLS FIRST, id"))
        for _ in range(8):
            if not pending:
                break
            next_pending = []
            progressed = False
            for row in pending:
                pid = row["parent_id"]
                if pid is not None and pid not in space_id_map:
                    next_pending.append(row)
                    continue
                parent_uuid = space_id_map.get(pid) if pid is not None else None
                print(f"[space] {row['name']} (parent={parent_uuid or 'root'})")
                space_id_map[row["id"]] = ensure_space(row["name"], f"{row['slug']}-{row['id']}", parent_uuid)
                progressed = True
            if not progressed:
                for row in next_pending:
                    space_id_map[row["id"]] = ensure_space(row["name"], f"{row['slug']}-{row['id']}")
                break
            pending = next_pending

    # 5. Posts (public blog + private space docs)
    migrated_public = 0
    migrated_private = 0
    if table_exists(conn, "posts"):
        existing_public_slugs = set()
        if not dry_run:
            _, pub_res = client.request("GET", f"/public/v1/sites/{handle}/posts")
            for p in (pub_res.get("posts") or []):
                existing_public_slugs.add(p["slug"])

        for row in conn.execute("SELECT * FROM posts ORDER BY id ASC"):
            slug = row["slug"]
            title = row["title"]
            excerpt = row["excerpt"] or ""
            content = row["content"] or ""
            status = row["status"]
            old_space_id = row["space_id"]
            cat_name = cat_by_id.get(row["category_id"], "Notes")

            target_space_id = space_id_map.get(old_space_id, blog_space_id) if old_space_id else blog_space_id
            is_public = old_space_id is None and status == "published"

            if is_public and slug in existing_public_slugs:
                print(f"[post] SKIP existing public slug={slug}")
                continue

            print(f"[post] {'PUBLIC' if is_public else 'PRIVATE'} slug={slug} title={title!r}")
            if dry_run:
                if is_public:
                    migrated_public += 1
                else:
                    migrated_private += 1
                continue

            st, created = client.request(
                "POST",
                "/api/v1/documents",
                {
                    "space_id": target_space_id,
                    "title": title,
                    "slug": slug,
                    "summary": excerpt,
                    "content_markdown": content,
                },
            )
            if st not in (200, 201):
                print(f"  WARN create doc {slug} failed ({st}): {created}", file=sys.stderr)
                continue

            doc = created.get("document", created)
            doc_id = doc.get("id")
            if is_public and doc_id:
                pst, pres = client.request(
                    "POST",
                    f"/api/v1/documents/{doc_id}/publish",
                    {"handle": handle, "tags": [cat_name]},
                )
                if pst not in (200, 201):
                    print(f"  WARN publish {slug} failed ({pst}): {pres}", file=sys.stderr)
                else:
                    migrated_public += 1
            else:
                migrated_private += 1

    print(f"\nDONE! migrated_public={migrated_public}, migrated_private={migrated_private}")


def main():
    parser = argparse.ArgumentParser(description="Migrate Cloudflare D1 export into XINGYU Go + PG18")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--sql", help="Path to wrangler d1 export .sql file")
    group.add_argument("--sqlite", help="Path to local SQLite .sqlite file")
    group.add_argument("--json", help="Path to JSON table dump exported via wrangler d1 execute")
    parser.add_argument("--target", default="http://127.0.0.1:8080", help="Go engine base URL")
    parser.add_argument("--handle", default="xingyu", help="Site handle")
    parser.add_argument("--email", default="admin@xingyu.local", help="Admin login email")
    parser.add_argument("--password", required=False, default="", help="Admin login password")
    parser.add_argument("--dry-run", action="store_true", help="Preview migration without writing")
    args = parser.parse_args()

    conn = load_sqlite(args.sql, args.sqlite, args.json)
    client = EngineClient(args.target)
    if not args.dry_run:
        if not args.password:
            raise SystemExit("ERROR: --password is required unless --dry-run is set")
        client.login(args.email, args.password)
    migrate(conn, client, args.handle, args.dry_run)


if __name__ == "__main__":
    main()
