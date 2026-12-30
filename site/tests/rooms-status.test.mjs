import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildAgentFleet } from "../features/islands/rooms/protocol.ts";

function makeSnapshot(overrides = {}) {
  return {
    room: "",
    rooms: ["cf-2291a", "xingyu"],
    can_post: true,
    updated: new Date(),
    online_relays: [
      {
        node_id: "work-pc",
        rooms: ["cf-2291a", "xingyu"],
        agents: ["agy", "codex", "grok", "claude-us"],
        last_seen_at: new Date().toISOString(),
        safe_mode: false,
        worktree_mode: true,
        agent_states: {
          agy: { health: "ready", busy: false, active_tasks: 0, mode: "full", reason: "ready" },
          codex: { health: "ready", busy: false, active_tasks: 0, mode: "full", reason: "ready" },
          grok: { health: "ready", busy: false, active_tasks: 0, mode: "full", reason: "ready" },
          "claude-us": { health: "ready", busy: false, active_tasks: 0, mode: "qa_only", reason: "ready" },
        },
      },
    ],
    messages: [],
    pending_decisions: [],
    recent_decisions: [],
    active_leases: [],
    live_streams: [],
    ...overrides,
  };
}

test("stale open/claimed test dispatches do not lock finished agents into working state", () => {
  const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const oneMinAgo = new Date(Date.now() - 60 * 1000).toISOString();
  const snap = makeSnapshot({
    messages: [
      {
        id: "stale-unmounted",
        room: "e2e-decision-loop",
        kind: "dispatch",
        status: "open",
        from_agent: "chatgpt",
        to_agent: "grok",
        body: "test unavailable agent",
        at: twoDaysAgo,
      },
      {
        id: "stale-claimed-mounted",
        room: "xingyu",
        kind: "dispatch",
        status: "claimed",
        from_agent: "human",
        to_agent: "agy",
        body: "old claimed task never closed",
        at: twoDaysAgo,
      },
      {
        id: "fresh-replied-result",
        room: "cf-2291a",
        session: "s1",
        kind: "result",
        status: "open",
        from_agent: "codex",
        to_agent: "human",
        body: "[ok=True | agent=codex]\n\nAll done.",
        at: oneMinAgo,
      },
    ],
  });

  const fleet = buildAgentFleet(snap, "", {}, true);
  const byName = new Map(fleet.map(f => [f.agent, f]));
  assert.equal(byName.get("grok")?.state, "standby");
  assert.equal(byName.get("agy")?.state, "standby");
  assert.equal(byName.get("codex")?.state, "standby");
  assert.equal(byName.get("claude-us")?.state, "standby");
  assert.equal(byName.get("claude-us")?.qaOnly, true);
});

test("fresh open dispatch before reply keeps brief working grace window then clears after reply", () => {
  const tenSecAgo = new Date(Date.now() - 10_000).toISOString();
  const twoSecAgo = new Date(Date.now() - 2_000).toISOString();

  const beforeReply = makeSnapshot({
    messages: [
      {
        id: "d-new",
        room: "cf-2291a",
        session: "s2",
        kind: "dispatch",
        status: "open",
        from_agent: "human",
        to_agent: "codex",
        body: "Run benchmark",
        at: tenSecAgo,
      },
    ],
  });
  const fleetBefore = buildAgentFleet(beforeReply, "", {}, true);
  assert.equal(fleetBefore.find(f => f.agent === "codex")?.state, "working");

  const afterReply = makeSnapshot({
    messages: [
      {
        id: "r-new",
        room: "cf-2291a",
        session: "s2",
        kind: "result",
        status: "open",
        from_agent: "codex",
        to_agent: "human",
        body: "[ok=True | agent=codex]\n\nFinished benchmark.",
        at: twoSecAgo,
      },
      beforeReply.messages[0],
    ],
  });
  const fleetAfter = buildAgentFleet(afterReply, "", {}, true);
  assert.equal(fleetAfter.find(f => f.agent === "codex")?.state, "standby");
});

test("real-time agent_states busy, degraded, and live_streams override fallback", () => {
  const snap = makeSnapshot({
    online_relays: [
      {
        node_id: "work-pc",
        rooms: ["cf-2291a"],
        agents: ["codex", "grok", "gemini"],
        last_seen_at: new Date().toISOString(),
        safe_mode: false,
        worktree_mode: true,
        agent_states: {
          codex: { health: "ready", busy: true, active_tasks: 1, mode: "full", reason: "ready" },
          grok: { health: "degraded", busy: false, active_tasks: 0, mode: "full", reason: "not signed in" },
          gemini: { health: "ready", busy: false, active_tasks: 0, mode: "full", reason: "ready" },
        },
      },
    ],
    live_streams: [
      {
        room: "cf-2291a",
        session: "live-1",
        agent: "gemini",
        phase: "thinking",
        current_action: "Reading code",
        elapsed_s: 4.2,
        updated_at: new Date().toISOString(),
      },
    ],
  });

  const fleet = buildAgentFleet(snap, "", {}, true);
  const byName = new Map(fleet.map(f => [f.agent, f]));
  assert.equal(byName.get("codex")?.state, "working");
  assert.equal(byName.get("gemini")?.state, "working");
  assert.equal(byName.get("grok")?.state, "degraded");
  assert.equal(byName.get("grok")?.degradedReason, "not signed in");
});

test("useRoom snapshot keeps stable identity so LiveRooms onData effect cannot loop", () => {
  const src = readFileSync(new URL("../features/islands/rooms/api.ts", import.meta.url), "utf8");
  assert.match(src, /const refresh = useCallback\(\(\) => setTick\(n => n \+ 1\), \[\]\)/);
  assert.match(src, /const snapshot = useMemo\(\(\) => \(\{[\s\S]*?\}\),\s*\[data, room, failure, live, refresh\]\)/);
  assert.doesNotMatch(src, /refresh:\s*\(\)\s*=>\s*setTick/);
});
