"use client";

import { request } from "@/features/islands/studio-kit";
import { buildBlindSearchTokens, transformOrthogonalVector } from "./blind_index.ts";
import { sm2Fingerprint } from "./sm2.ts";
import {
  clearLocalWrappedKeyRing,
  createKeyIdentityFromPrivateHex,
  generateFreshKeyPairWithPassphrase,
  getE2eeAccountScope,
  getUnlockedKeySession,
  loadLocalWrappedKeyRing,
  openE2eeChunk,
  openE2eeDocument,
  parseE2eeDocument,
  parseInlineVaultToken,
  rotateEmbeddedVaultBlocks,
  saveLocalWrappedKeyRing,
  sealE2eeChunk,
  sealE2eeDocument,
  setE2eeAccountScope,
  setUnlockedKeySession,
  unwrapPrivateKeyWithPassphrase,
  wrapPrivateKeyWithPassphrase,
  type DocumentSecretPayload,
  type RecipientPublicKey,
  type UnlockedKeyIdentity,
  type WrappedLocalKeyRing,
} from "./vault.ts";

let principalScopePromise: Promise<string> | null = null;

/**
 * Guarantees the local E2EE storage namespace matches the active account.
 * - Studio binds the scope synchronously from `account.id` (or `demo` for `?demo=1`).
 * - Other pages (e.g. public article readers) resolve the signed-in principal lazily via /api/v1/me.
 * - Signed-out visitors stay in the isolated `guest` namespace.
 */
export async function ensureE2eeAccountScope(demo = false): Promise<string> {
  if (demo) {
    setE2eeAccountScope("demo");
    return "demo";
  }
  const bound = getE2eeAccountScope();
  if (bound) return bound;
  if (!principalScopePromise) {
    principalScopePromise = (async () => {
      try {
        const me = await request<{ ActorID?: string; user_id?: string }>("/api/v1/me");
        const id = (me?.ActorID || me?.user_id || "").trim();
        if (id) {
          setE2eeAccountScope(id);
          return id;
        }
      } catch {
        // Not signed in or engine unavailable: keep using the isolated guest namespace.
      }
      return "guest";
    })().finally(() => { principalScopePromise = null; });
  }
  return principalScopePromise;
}

export type ServerE2EEKey = {
  id: string;
  principal_id: string;
  kid: string;
  label: string;
  algorithm: string;
  public_key: string;
  fingerprint: string;
  encrypted_backup?: string;
  status: "active" | "rotated" | "revoked";
  created_at: string;
  rotated_at?: string;
  revoked_at?: string;
};

export type MCPUnlockStatus = {
  unlocked: boolean;
  kid?: string;
  fingerprint?: string;
  unlocked_at?: string;
  expires_at?: string;
  ttl_seconds?: number;
};

export async function fetchServerE2EEKeys(scope: "self" | "tenant" = "self"): Promise<ServerE2EEKey[]> {
  const res = await request<{ keys: ServerE2EEKey[] }>(`/api/v1/e2ee/keys?scope=${scope}`);
  return res.keys ?? [];
}

export async function registerServerE2EEKey(input: {
  kid: string;
  label: string;
  public_key: string;
  encrypted_backup?: string;
}): Promise<ServerE2EEKey> {
  const res = await request<{ key: ServerE2EEKey }>("/api/v1/e2ee/keys", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return res.key;
}

export async function revokeServerE2EEKey(kid: string): Promise<void> {
  await request(`/api/v1/e2ee/keys/${encodeURIComponent(kid)}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "revoked" }),
  });
}

export async function fetchMCPUnlockStatus(): Promise<MCPUnlockStatus> {
  return request<MCPUnlockStatus>("/api/v1/e2ee/mcp-unlock");
}

export async function enableMCPUnlock(ttlMinutes = 15, identity?: UnlockedKeyIdentity | null): Promise<MCPUnlockStatus> {
  const id = identity ?? getUnlockedKeySession();
  if (!id) throw new Error("请先解锁本机 SM2 私钥后再授权云端 MCP");
  return request<MCPUnlockStatus>("/api/v1/e2ee/mcp-unlock", {
    method: "POST",
    body: JSON.stringify({
      private_key: id.privateHex,
      kid: id.kid,
      ttl_minutes: ttlMinutes,
    }),
  });
}

export async function disableMCPUnlock(): Promise<void> {
  await request("/api/v1/e2ee/mcp-unlock", { method: "DELETE" });
}

export async function createAndSaveKeyPair(
  passphrase: string,
  label: string,
  syncEncryptedBackupToCloud: boolean,
  demo = false,
): Promise<{ wrapped: WrappedLocalKeyRing; unlocked: UnlockedKeyIdentity }> {
  await ensureE2eeAccountScope(demo);
  const { wrapped, unlocked } = generateFreshKeyPairWithPassphrase(passphrase, label);
  await saveLocalWrappedKeyRing(wrapped);
  setUnlockedKeySession(unlocked);
  if (!demo) {
    await registerServerE2EEKey({
      kid: wrapped.kid,
      label: wrapped.label,
      public_key: wrapped.publicKey,
      encrypted_backup: syncEncryptedBackupToCloud ? JSON.stringify(wrapped) : "",
    });
  }
  return { wrapped, unlocked };
}

function tryUnwrapWithPassphrase(wrapped: WrappedLocalKeyRing, passphrase: string): UnlockedKeyIdentity | null {
  try {
    return unwrapPrivateKeyWithPassphrase(wrapped, passphrase);
  } catch {
    const trimmed = passphrase.trim();
    if (trimmed && trimmed !== passphrase) {
      try {
        return unwrapPrivateKeyWithPassphrase(wrapped, trimmed);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function unlockLocalOrCloudKey(passphrase: string, demo = false): Promise<UnlockedKeyIdentity> {
  await ensureE2eeAccountScope(demo);
  const checkedKeys: string[] = [];
  const local = await loadLocalWrappedKeyRing();
  if (local) {
    const unlocked = tryUnwrapWithPassphrase(local, passphrase);
    if (unlocked) {
      setUnlockedKeySession(unlocked);
      return unlocked;
    }
    checkedKeys.push(`${local.kid}（本机 ${local.fingerprint.slice(0, 8)}）`);
  }
  if (!demo) {
    const keys = await fetchServerE2EEKeys("self");
    for (const k of keys) {
      if (!k.encrypted_backup) continue;
      try {
        const parsed = JSON.parse(k.encrypted_backup) as WrappedLocalKeyRing;
        if (local && parsed.kid === local.kid && parsed.ct === local.ct) {
          continue;
        }
        const unlocked = tryUnwrapWithPassphrase(parsed, passphrase);
        if (unlocked) {
          await saveLocalWrappedKeyRing(parsed);
          setUnlockedKeySession(unlocked);
          return unlocked;
        }
        checkedKeys.push(`${parsed.kid || k.kid}（云端 ${k.fingerprint.slice(0, 8)}）`);
      } catch {
        // Ignore malformed backup entries and continue checking remaining backups
      }
    }
  }
  if (checkedKeys.length > 0) {
    const uniqueChecked = Array.from(new Set(checkedKeys)).slice(0, 4).join("、");
    throw new Error(
      `保护口令与已找到的密钥不匹配（已校验：${uniqueChecked}）。请检查大小写、全半角标点或空格（注意：这里要填创建 SM2 主密钥时的保护口令，不是登录密码或单条密文独立口令）。若忘记口令，请切到「粘贴私钥 / 备份」导入 64 位 SM2 私钥或 .xingyu-key.json。`,
    );
  }
  throw new Error("未找到本机或云端加密备份密钥，请先生成密钥或导入备份文件");
}

export async function importPrivateKeyBackup(
  rawText: string,
  passphraseForBackupOrNewLock: string,
  syncEncryptedBackupToCloud: boolean,
  demo = false,
): Promise<UnlockedKeyIdentity> {
  const trimmed = rawText.trim();
  let unlocked: UnlockedKeyIdentity;
  let wrapped: WrappedLocalKeyRing;

  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as WrappedLocalKeyRing;
    unlocked = unwrapPrivateKeyWithPassphrase(parsed, passphraseForBackupOrNewLock);
    wrapped = parsed;
  } else {
    unlocked = createKeyIdentityFromPrivateHex(trimmed);
    wrapped = wrapPrivateKeyWithPassphrase(unlocked.privateHex, passphraseForBackupOrNewLock, {
      kid: unlocked.kid,
      label: unlocked.label,
    });
  }
  await ensureE2eeAccountScope(demo);
  await saveLocalWrappedKeyRing(wrapped);
  setUnlockedKeySession(unlocked);
  if (!demo) {
    await registerServerE2EEKey({
      kid: wrapped.kid,
      label: wrapped.label,
      public_key: wrapped.publicKey,
      encrypted_backup: syncEncryptedBackupToCloud ? JSON.stringify(wrapped) : "",
    });
  }
  return unlocked;
}

const COLLAB_STORAGE_PREFIX = "xingyu:e2ee:extra-recipients:";

function collabStorageKey(scope?: string | null): string {
  const resolved = scope === undefined ? getE2eeAccountScope() : scope;
  return COLLAB_STORAGE_PREFIX + ((resolved ?? "").trim() || "guest");
}

export function loadExtraRecipients(scope?: string | null): RecipientPublicKey[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(collabStorageKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecipientPublicKey[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveExtraRecipients(list: RecipientPublicKey[], scope?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(collabStorageKey(scope), JSON.stringify(list));
  } catch {
    // ignore quota / privacy-mode failures
  }
}

export function loadKnownRecipients(session: UnlockedKeyIdentity | null): RecipientPublicKey[] {
  const map = new Map<string, RecipientPublicKey>();
  if (session) {
    map.set(session.publicHex, {
      kid: session.kid,
      publicKey: session.publicHex,
      fingerprint: sm2Fingerprint(session.publicHex),
      label: session.label || "当前主私钥",
    });
  }
  for (const item of loadExtraRecipients()) {
    if (item?.publicKey && !map.has(item.publicKey)) map.set(item.publicKey, item);
  }
  return Array.from(map.values());
}

/**
 * Quick interactive unlock used right inside inline secret clicks:
 * accepts either the local/cloud backup passphrase OR a pasted 64-hex SM2 private key.
 */
export async function unlockKeySessionQuick(
  passphraseOrPrivateHex: string,
  demo = false,
): Promise<UnlockedKeyIdentity> {
  const clean = passphraseOrPrivateHex.trim();
  if (!clean) {
    throw new Error("请输入私钥口令或粘贴 SM2 私钥");
  }
  const maybeHex = clean.replace(/^0x/i, "");
  if (/^[0-9a-fA-F]{64}$/.test(maybeHex)) {
    const unlocked = createKeyIdentityFromPrivateHex(maybeHex);
    setUnlockedKeySession(unlocked);
    return unlocked;
  }
  return unlockLocalOrCloudKey(clean, demo);
}

export async function clearLocalKeyAndLock(): Promise<void> {
  setUnlockedKeySession(null);
  await ensureE2eeAccountScope();
  await clearLocalWrappedKeyRing();
}

export async function rekeyLocalPassphrase(
  newPassphrase: string,
  syncEncryptedBackupToCloud: boolean,
  demo = false,
): Promise<WrappedLocalKeyRing> {
  const session = getUnlockedKeySession();
  if (!session) {
    throw new Error("请先解锁当前 SM2 私钥后再修改保护口令");
  }
  if (!newPassphrase || newPassphrase.trim().length < 8) {
    throw new Error("新保护口令至少需要 8 个字符（建议使用 12 位以上混合口令）");
  }
  await ensureE2eeAccountScope(demo);
  const wrapped = wrapPrivateKeyWithPassphrase(session.privateHex, newPassphrase.trim(), {
    kid: session.kid,
    label: session.label,
  });
  await saveLocalWrappedKeyRing(wrapped);
  if (!demo && syncEncryptedBackupToCloud) {
    await registerServerE2EEKey({
      kid: wrapped.kid,
      label: wrapped.label,
      public_key: wrapped.publicKey,
      encrypted_backup: JSON.stringify(wrapped),
    });
  }
  return wrapped;
}

export function splitPlaintextForSearch(title: string, summary: string, markdown: string) {
  const sanitized = markdown
    .replace(/```xingyu-vault\s*\n([\s\S]*?)```/g, (_m, body: string) => {
      try {
        const parsed = JSON.parse(body.trim()) as { title?: string; hint?: string };
        return [parsed.title || "加密凭据", parsed.hint || ""].filter(Boolean).join(" · ");
      } catch {
        return "加密凭据";
      }
    })
    .replace(/`xyv1:([A-Za-z0-9_-]+)`/g, full => {
      const parsed = parseInlineVaultToken(full);
      return parsed?.title || "加密凭据";
    });
  const lines = sanitized.split(/\r?\n/);
  const slices: Array<{ start_line: number; end_line: number; ast_path: string; text: string }> = [];
  let buf: string[] = [];
  let startLine = 1;
  let curHeading = title || "正文";

  const flush = (endLine: number) => {
    const joined = buf.join("\n").trim();
    if (joined) {
      slices.push({
        start_line: startLine,
        end_line: Math.max(startLine, endLine),
        ast_path: curHeading,
        text: `${title}${summary ? " · " + summary : ""}\n${joined}`,
      });
    }
    buf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const h = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    if (h && buf.length > 0) {
      flush(i);
      startLine = i + 1;
    }
    if (h) curHeading = h[2]!.trim();
    buf.push(line);
    if (buf.join("\n").length >= 800) {
      flush(i + 1);
      startLine = i + 2;
    }
  }
  flush(lines.length);
  if (slices.length === 0) {
    slices.push({ start_line: 1, end_line: 1, ast_path: title || "正文", text: `${title} ${summary}`.trim() || "empty" });
  }
  return slices.slice(0, 48);
}

export async function syncBlindedSearchIndex(
  documentId: string,
  payload: DocumentSecretPayload,
  identity: UnlockedKeyIdentity,
  recipients: RecipientPublicKey[],
): Promise<number> {
  const slices = splitPlaintextForSearch(payload.title, payload.summary, payload.content_markdown);
  let rawVectors: number[][] = [];
  try {
    const emb = await request<{ enabled: boolean; vectors?: number[][] }>("/api/v1/e2ee/embed", {
      method: "POST",
      body: JSON.stringify({ inputs: slices.map(s => s.text.slice(0, 2000)) }),
    });
    if (emb.enabled && Array.isArray(emb.vectors)) rawVectors = emb.vectors;
  } catch {
    // Graceful fallback: blind keyword tokens remain searchable even if embedding service is unavailable
  }

  const chunks = slices.map((sl, idx) => {
    const rawVec = rawVectors[idx];
    const blindVec = rawVec && rawVec.length > 0 ? transformOrthogonalVector(identity.searchSeedHex, rawVec) : undefined;
    const chunkEnv = sealE2eeChunk(
      {
        title: payload.title,
        ast_path: sl.ast_path,
        snippet: sl.text.slice(0, 600),
      },
      recipients,
    );
    return {
      chunk_index: idx,
      start_line: sl.start_line,
      end_line: sl.end_line,
      encrypted_raw: JSON.stringify(chunkEnv),
      blind_tokens: buildBlindSearchTokens(identity.searchSeedHex, sl.text, 256),
      ...(blindVec ? { blind_vector: blindVec } : {}),
    };
  });

  const res = await request<{ ok: boolean; stored: number }>("/api/v1/e2ee/chunks", {
    method: "POST",
    body: JSON.stringify({ document_id: documentId, kid: identity.kid, chunks }),
  });
  return res.stored ?? 0;
}

export type DecryptedE2eeHit = {
  chunk_id: string;
  document_id: string;
  space_id: string;
  title: string;
  ast_path: string;
  snippet: string;
  start_line: number;
  end_line: number;
  score: number;
  source: string;
};

export async function searchE2eeDocuments(query: string, identity: UnlockedKeyIdentity): Promise<DecryptedE2eeHit[]> {
  const blindTokens = buildBlindSearchTokens(identity.searchSeedHex, query, 64);
  let blindVector: number[] | undefined;
  try {
    const emb = await request<{ enabled: boolean; vectors?: number[][] }>("/api/v1/e2ee/embed", {
      method: "POST",
      body: JSON.stringify({ inputs: [query] }),
    });
    if (emb.enabled && emb.vectors?.[0]?.length) {
      blindVector = transformOrthogonalVector(identity.searchSeedHex, emb.vectors[0]);
    }
  } catch { /* fallback to blind tokens only */ }

  const res = await request<{
    hits: Array<{
      chunk_id: string;
      document_id: string;
      space_id: string;
      start_line: number;
      end_line: number;
      snippet: string;
      score: number;
      source: string;
    }>;
  }>("/api/v1/e2ee/search", {
    method: "POST",
    body: JSON.stringify({
      blind_tokens: blindTokens,
      ...(blindVector ? { blind_vector: blindVector } : {}),
      top_k: 12,
    }),
  });

  const out: DecryptedE2eeHit[] = [];
  for (const h of res.hits ?? []) {
    const opened = openE2eeChunk(h.snippet, identity.privateHex);
    if (!opened) continue;
    out.push({
      chunk_id: h.chunk_id,
      document_id: h.document_id,
      space_id: h.space_id,
      title: opened.title,
      ast_path: opened.ast_path,
      snippet: opened.snippet,
      start_line: h.start_line,
      end_line: h.end_line,
      score: h.score,
      source: h.source,
    });
  }
  return out;
}

export async function rotateAllKeysAndDocuments(options: {
  newPassphrase: string;
  label: string;
  syncBackup: boolean;
  purgePlaintextHistory: boolean;
  revokeOldKey?: boolean;
  extraRecipients?: RecipientPublicKey[];
}): Promise<{
  newWrapped: WrappedLocalKeyRing;
  newUnlocked: UnlockedKeyIdentity;
  rotatedDocs: number;
  skippedDocs: number;
}> {
  const current = getUnlockedKeySession();
  if (!current) {
    throw new Error("轮换密钥前，请先使用当前私钥解锁");
  }
  await ensureE2eeAccountScope();
  const { wrapped: newWrapped, unlocked: newUnlocked } = generateFreshKeyPairWithPassphrase(
    options.newPassphrase,
    options.label || current.label || "主私钥",
  );
  await registerServerE2EEKey({
    kid: newWrapped.kid,
    label: newWrapped.label,
    public_key: newWrapped.publicKey,
    encrypted_backup: options.syncBackup ? JSON.stringify(newWrapped) : "",
  });

  const docsRes = await request<{
    documents: Array<{
      id: string;
      head_version: number;
      title: string;
      content_markdown: string;
      e2ee_enabled: boolean;
    }>;
  }>("/api/v1/e2ee/documents");

  const recipients: RecipientPublicKey[] = [
    {
      kid: newUnlocked.kid,
      publicKey: newUnlocked.publicHex,
      fingerprint: sm2Fingerprint(newUnlocked.publicHex),
      label: newUnlocked.label,
    },
    ...(options.extraRecipients ?? []),
  ];

  const batchEntries: Array<{
    document_id: string;
    base_version: number;
    title?: string;
    content_markdown: string;
    e2ee_enabled: boolean;
  }> = [];
  const reindexQueue: Array<{ docId: string; payload: DocumentSecretPayload }> = [];
  let skippedDocs = 0;

  for (const d of docsRes.documents ?? []) {
    if (d.e2ee_enabled) {
      const env = parseE2eeDocument(d.content_markdown);
      if (!env) { skippedDocs++; continue; }
      try {
        const opened = openE2eeDocument(env, current.privateHex);
        const blockRot = rotateEmbeddedVaultBlocks(opened.content_markdown, current.privateHex, recipients);
        const nextPayload: DocumentSecretPayload = { ...opened, content_markdown: blockRot.markdown };
        const resealed = sealE2eeDocument(nextPayload, recipients);
        batchEntries.push({
          document_id: d.id,
          base_version: d.head_version,
          title: resealed.mask_title,
          content_markdown: JSON.stringify(resealed),
          e2ee_enabled: true,
        });
        reindexQueue.push({ docId: d.id, payload: nextPayload });
      } catch {
        skippedDocs++;
      }
    } else {
      const rot = rotateEmbeddedVaultBlocks(d.content_markdown, current.privateHex, recipients);
      if (rot.changed) {
        batchEntries.push({
          document_id: d.id,
          base_version: d.head_version,
          title: d.title,
          content_markdown: rot.markdown,
          e2ee_enabled: false,
        });
      }
    }
  }

  let rotatedDocs = 0;
  if (batchEntries.length > 0) {
    const batchRes = await request<{ ok: boolean; updated_documents: number }>("/api/v1/e2ee/rotate-batch", {
      method: "POST",
      body: JSON.stringify({
        old_kid: current.kid,
        new_kid: newUnlocked.kid,
        purge_history: options.purgePlaintextHistory,
        documents: batchEntries,
      }),
    });
    rotatedDocs = batchRes.updated_documents ?? batchEntries.length;
  }
  const targetOldStatus = options.revokeOldKey ? "revoked" : "rotated";
  if (batchEntries.length === 0 || options.revokeOldKey) {
    await request(`/api/v1/e2ee/keys/${encodeURIComponent(current.kid)}/status`, {
      method: "POST",
      body: JSON.stringify({ status: targetOldStatus }),
    });
  }
  await disableMCPUnlock().catch(() => null);

  for (const item of reindexQueue) {
    await syncBlindedSearchIndex(item.docId, item.payload, newUnlocked, recipients).catch(() => 0);
  }

  await saveLocalWrappedKeyRing(newWrapped);
  setUnlockedKeySession(newUnlocked);

  return { newWrapped, newUnlocked, rotatedDocs, skippedDocs };
}
