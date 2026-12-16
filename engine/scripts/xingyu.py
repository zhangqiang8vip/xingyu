#!/usr/bin/env python3
"""
XINGYU Unified Local CLI (engine/scripts/xingyu.py)

One single entrypoint unifying all XINGYU local War Room capabilities:
  - init      : One-time setup (~/.xingyu/config.json: PAT, PC name, project map, CLI probe)
  - up        : Start the local multi-agent Relay daemon with zero repeated flags
  - status    : Check local CLI probe + live cloud War Room overview (online PCs, pending decisions, leases, drifted docs)
  - sessions  : List, attach, or auto-attach existing local CLI sessions with [XY:<room>/<session>] unified titles
  - brief     : Preview or force-refresh the token-budgeted per-project brief (.xingyu-context.md)
  - worktrees : List active .xingyu-worktrees/ agent branches
  - review    : Run cross-model read-only diff review + optional tests on an agent branch
  - merge     : Squash-merge an approved agent branch into target and optionally prune worktree
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

import xingyu_context_sync as xy_ctx  # noqa: E402
import xingyu_merge_gate as xy_mg  # noqa: E402
import xingyu_relay as xy_relay  # noqa: E402
import xingyu_sessions as xy_sess  # noqa: E402

CONFIG_PATH = Path.home() / ".xingyu" / "config.json"


def load_config() -> dict:
    cfg: dict = {
        "url": os.environ.get("XINGYU_MCP_URL", xy_relay.DEFAULT_MCP_URL),
        "pat": os.environ.get("XINGYU_PAT", ""),
        "node_id": os.environ.get("XINGYU_NODE_ID", ""),
        "projects": {},
        "agents": "auto",
        "worktree": True,
        "enforce_lease_hook": True,
        "safe": False,
        "default_models": {},
    }
    if CONFIG_PATH.exists():
        try:
            saved = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                cfg.update({k: v for k, v in saved.items() if v is not None})
        except Exception:
            pass
    if not cfg.get("node_id") and xy_relay.NODE_CONFIG_PATH.exists():
        try:
            cfg["node_id"] = json.loads(xy_relay.NODE_CONFIG_PATH.read_text(encoding="utf-8")).get("node_id", "")
        except Exception:
            pass
    # Env overrides win when explicitly set
    if os.environ.get("XINGYU_PAT"):
        cfg["pat"] = os.environ["XINGYU_PAT"]
    if os.environ.get("XINGYU_MCP_URL"):
        cfg["url"] = os.environ["XINGYU_MCP_URL"]
    return cfg


def save_config(cfg: dict) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    if cfg.get("node_id"):
        xy_relay.NODE_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        xy_relay.NODE_CONFIG_PATH.write_text(
            json.dumps({"node_id": cfg["node_id"]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


def infer_room_for_dir(cfg: dict, target_dir: Path) -> str:
    norm_target = os.path.normcase(os.path.normpath(str(target_dir.resolve())))
    for room, path_str in (cfg.get("projects") or {}).items():
        if os.path.normcase(os.path.normpath(str(Path(path_str).resolve()))) == norm_target:
            return room
    return target_dir.resolve().name.lower()


def cmd_init(args: argparse.Namespace) -> int:
    cfg = load_config()
    url = args.url or cfg["url"]
    pat = args.pat or cfg["pat"]
    node_id = args.node_id or cfg["node_id"]
    projects = dict(cfg.get("projects") or {})

    if sys.stdin.isatty():
        if not pat:
            pat = input("XINGYU PAT (xy_pat_...): ").strip()
        if not node_id:
            node_id = input("给这台电脑起个名字 (例如 家里台式机 / 公司笔记本): ").strip()
        if not args.map and not projects:
            cwd = Path.cwd().resolve()
            default_room = cwd.name.lower()
            entered = input(f"绑定当前目录 {cwd} 为项目房间名 [默认 {default_room}]: ").strip() or default_room
            projects[entered] = str(cwd)

    for item in args.map or []:
        if "=" not in item:
            print(f"Error: invalid --map {item!r}, expected room=path", file=sys.stderr)
            return 2
        k, v = item.split("=", 1)
        projects[k.strip()] = str(Path(v).resolve())

    if not node_id:
        print("Error: --node-id is required", file=sys.stderr)
        return 2

    cfg["url"] = url
    cfg["pat"] = pat
    cfg["node_id"] = node_id
    cfg["projects"] = projects
    if args.agents:
        cfg["agents"] = args.agents
    save_config(cfg)

    active, report = xy_relay.probe_available_agents(None)
    print(f"Saved config -> {CONFIG_PATH}")
    print(f"  node_id  : {node_id}")
    print(f"  url      : {url}")
    print(f"  projects : {projects}")
    print(f"  CLIs     : active={active} | probe={report}")
    print("\nReady! Run `python engine/scripts/xingyu.py up` anytime to start the War Room relay.")
    return 0


def cmd_up(args: argparse.Namespace) -> int:
    cfg = load_config()
    url = args.url or cfg["url"]
    pat = args.pat or cfg["pat"]
    node_id = args.node_id or cfg["node_id"]
    projects = dict(cfg.get("projects") or {})
    for item in args.map or []:
        if "=" in item:
            k, v = item.split("=", 1)
            projects[k.strip()] = str(Path(v).resolve())
    if not projects:
        cwd = Path.cwd().resolve()
        projects[cwd.name.lower()] = str(cwd)

    if not pat:
        print("Error: PAT not configured. Run `python engine/scripts/xingyu.py init` or set XINGYU_PAT.", file=sys.stderr)
        return 2

    argv = [
        "xingyu_relay.py",
        "--url", url,
        "--pat", pat,
        "--agents", args.agents or cfg.get("agents", "auto"),
    ]
    if node_id:
        argv += ["--node-id", node_id]
    for room, path_str in projects.items():
        argv += ["--map", f"{room}={path_str}"]
    for ag, mdl in (cfg.get("default_models") or {}).items():
        argv += ["--default-model", f"{ag}={mdl}"]
    if not args.no_worktree and cfg.get("worktree", True):
        argv.append("--worktree")
    if cfg.get("enforce_lease_hook", True):
        argv.append("--enforce-lease-hook")
    if args.safe or cfg.get("safe", False):
        argv.append("--safe")
    if args.once:
        argv.append("--once")

    old_argv = sys.argv
    try:
        sys.argv = argv
        return xy_relay.main()
    finally:
        sys.argv = old_argv


def cmd_status(args: argparse.Namespace) -> int:
    cfg = load_config()
    active, report = xy_relay.probe_available_agents(None)
    out: dict = {
        "config_path": str(CONFIG_PATH),
        "configured": CONFIG_PATH.exists(),
        "node_id": cfg.get("node_id") or "(unset)",
        "projects": cfg.get("projects") or {},
        "local_clis": {"active": active, "probe": report},
    }
    pat = args.pat or cfg.get("pat", "")
    url = (args.url or cfg.get("url", xy_relay.DEFAULT_MCP_URL)).rstrip("/")
    if pat:
        base = url[:-4] if url.endswith("/mcp") else url
        room_q = f"?room={args.room}" if args.room else ""
        ov_url = f"{base}/api/engine/api/v1/war-room/overview{room_q}"
        try:
            req = urllib.request.Request(
                ov_url,
                headers={"Authorization": f"Bearer {pat}", "User-Agent": "XingyuCLI/2.6"},
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                ov = json.loads(resp.read().decode("utf-8", "replace"))
            out["cloud_war_room"] = {
                "online_relays": [
                    {"node_id": n.get("node_id"), "rooms": n.get("rooms"), "agents": n.get("agents")}
                    for n in ov.get("online_relays", [])
                ],
                "pending_decisions": len(ov.get("pending_decisions", [])),
                "active_leases": len(ov.get("active_leases", [])),
                "recent_decisions": len(ov.get("recent_decisions", [])),
                "health_summary": (ov.get("knowledge_health") or {}).get("summary", {}),
            }
        except Exception as exc:
            out["cloud_war_room_error"] = str(exc)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def cmd_sessions(args: argparse.Namespace) -> int:
    cfg = load_config()
    repo_dir = Path(args.dir).resolve()
    if args.action == "list":
        agents = [a.strip().lower() for a in args.agents.split(",") if a.strip()]
        items = xy_sess.discover_sessions(repo_dir, agents=agents, limit=args.limit)
        print(json.dumps({"dir": str(repo_dir), "count": len(items), "sessions": items}, ensure_ascii=False, indent=2))
        return 0
    room = args.room or infer_room_for_dir(cfg, repo_dir)
    if args.action == "attach":
        if not args.id or not args.agent:
            print("Error: --id and --agent are required for attach", file=sys.stderr)
            return 2
        res = xy_sess.resolve_session_for_dispatch(
            room=room, session_name=args.session, agent=args.agent, repo_dir=repo_dir,
            explicit_native_id=args.id, session_title=args.title,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    if args.action == "auto-attach":
        if not args.agent:
            print("Error: --agent is required for auto-attach", file=sys.stderr)
            return 2
        res = xy_sess.resolve_session_for_dispatch(
            room=room, session_name=args.session, agent=args.agent, repo_dir=repo_dir,
            session_title=args.title or args.query, auto_attach=True, task_body=args.query,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    return 0


def cmd_brief(args: argparse.Namespace) -> int:
    cfg = load_config()
    repo_dir = Path(args.dir).resolve()
    room = args.room or infer_room_for_dir(cfg, repo_dir)
    brief = xy_ctx.sync_project_brief(
        args.url or cfg["url"],
        args.pat or cfg["pat"],
        room,
        repo_dir,
        max_chars=args.max_chars,
        force=args.force,
    )
    print(brief)
    return 0


def cmd_worktrees(args: argparse.Namespace) -> int:
    repo_dir = Path(args.dir).resolve()
    print(json.dumps({"repo": str(repo_dir), "worktrees": xy_mg.list_worktrees(repo_dir, args.base)}, ensure_ascii=False, indent=2))
    return 0


def cmd_review(args: argparse.Namespace) -> int:
    cfg = load_config()
    repo_dir = Path(args.dir).resolve()
    room = args.post_room or (infer_room_for_dir(cfg, repo_dir) if args.post else "")
    res = xy_mg.run_cross_review(
        repo_dir,
        args.branch,
        base_ref=args.base,
        reviewer=args.reviewer,
        test_cmd=args.test_cmd,
        url=args.url or cfg["url"],
        pat=args.pat or cfg["pat"],
        post_room=room,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res["approved"] else 1


def cmd_merge(args: argparse.Namespace) -> int:
    repo_dir = Path(args.dir).resolve()
    res = xy_mg.squash_merge_branch(
        repo_dir, args.branch, target=args.target, commit_msg=args.message, prune=args.prune
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="xingyu",
        description="XINGYU Unified Local CLI — init | up | status | sessions | brief | worktrees | review | merge",
    )
    sub = p.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", help="One-time setup (~/.xingyu/config.json)")
    p_init.add_argument("--url", default="")
    p_init.add_argument("--pat", default="")
    p_init.add_argument("--node-id", default="")
    p_init.add_argument("--map", action="append", default=[], help="room=path (repeatable)")
    p_init.add_argument("--agents", default="auto")
    p_init.set_defaults(func=cmd_init)

    p_up = sub.add_parser("up", help="Start the local multi-agent Relay daemon")
    p_up.add_argument("--url", default="")
    p_up.add_argument("--pat", default="")
    p_up.add_argument("--node-id", default="")
    p_up.add_argument("--map", action="append", default=[])
    p_up.add_argument("--agents", default="")
    p_up.add_argument("--no-worktree", action="store_true")
    p_up.add_argument("--safe", action="store_true")
    p_up.add_argument("--once", action="store_true")
    p_up.set_defaults(func=cmd_up)

    p_st = sub.add_parser("status", help="Show local CLI probe + cloud War Room overview")
    p_st.add_argument("--room", default="")
    p_st.add_argument("--url", default="")
    p_st.add_argument("--pat", default="")
    p_st.set_defaults(func=cmd_status)

    p_se = sub.add_parser("sessions", help="Discover, attach & unify existing local CLI sessions")
    p_se.add_argument("action", choices=["list", "attach", "auto-attach"])
    p_se.add_argument("--dir", default=".")
    p_se.add_argument("--room", default="")
    p_se.add_argument("--session", default="default")
    p_se.add_argument("--agent", default="")
    p_se.add_argument("--agents", default="claude,codex,agy")
    p_se.add_argument("--id", default="")
    p_se.add_argument("--query", default="")
    p_se.add_argument("--title", default="")
    p_se.add_argument("--limit", type=int, default=15)
    p_se.set_defaults(func=cmd_sessions)

    p_br = sub.add_parser("brief", help="Sync & display compact per-project brief (.xingyu-context.md)")
    p_br.add_argument("--dir", default=".")
    p_br.add_argument("--room", default="")
    p_br.add_argument("--url", default="")
    p_br.add_argument("--pat", default="")
    p_br.add_argument("--max-chars", type=int, default=xy_ctx.DEFAULT_MAX_CHARS)
    p_br.add_argument("--force", action="store_true")
    p_br.set_defaults(func=cmd_brief)

    p_wt = sub.add_parser("worktrees", help="List active .xingyu-worktrees/ agent branches")
    p_wt.add_argument("--dir", default=".")
    p_wt.add_argument("--base", default="main")
    p_wt.set_defaults(func=cmd_worktrees)

    p_rv = sub.add_parser("review", help="Run cross-model read-only review + optional tests")
    p_rv.add_argument("branch")
    p_rv.add_argument("--dir", default=".")
    p_rv.add_argument("--base", default="main")
    p_rv.add_argument("--reviewer", default="")
    p_rv.add_argument("--test-cmd", default="")
    p_rv.add_argument("--post", action="store_true", help="Post review card to inferred War Room")
    p_rv.add_argument("--post-room", default="")
    p_rv.add_argument("--url", default="")
    p_rv.add_argument("--pat", default="")
    p_rv.set_defaults(func=cmd_review)

    p_mg = sub.add_parser("merge", help="Squash-merge an approved agent branch into target")
    p_mg.add_argument("branch")
    p_mg.add_argument("--dir", default=".")
    p_mg.add_argument("--target", default="main")
    p_mg.add_argument("--message", default="")
    p_mg.add_argument("--prune", action="store_true")
    p_mg.set_defaults(func=cmd_merge)

    return p


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return int(args.func(args) or 0)


if __name__ == "__main__":
    raise SystemExit(main())
