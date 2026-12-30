"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { loadKnownRecipients, unlockKeySessionQuick } from "../crypto/client-sync";
import {
  detectSuiteFromPublicKey,
  getLeaseVersion,
  isPinLockedPayload,
  keySuiteOf,
  openVaultBlockAsync,
  parseInlineVaultToken,
  parseVaultBlock,
  registerPinLease,
  sealInlineVaultTokenAsync,
  sealInlineVaultTokenWithPinAsync,
  sealVaultBlockAsync,
  sealVaultBlockWithPinAsync,
  subscribeKeySession,
  tryOpenVaultEnvelopeWithLeasesAsync,
  unlockPinLockedPayloadAsync,
  vaultSecretToMarkdown,
  type VaultBlockEnvelope,
  type VaultLeaseResolution,
  type VaultSecretPayload,
} from "../crypto/vault";
import "./vault.css";

const LOCKED_SM2_RESOLUTION: VaultLeaseResolution = { state: "locked-sm2" };

function useLeaseVersion(): number {
  const [ver, setVer] = useState<number>(() => getLeaseVersion());
  useEffect(() => subscribeKeySession(() => setVer(getLeaseVersion())), []);
  return ver;
}

function useVaultLeaseResolution(
  env: VaultBlockEnvelope | null,
  leaseVer: number,
): VaultLeaseResolution {
  // Key by serialized envelope so parent re-renders that recreate equal objects do not re-decrypt or flicker.
  const envKey = useMemo(() => (env ? JSON.stringify(env) : ""), [env]);
  const [resolved, setResolved] = useState<{
    envKey: string;
    leaseVer: number;
    resolution: VaultLeaseResolution;
  }>({ envKey: "", leaseVer: -1, resolution: LOCKED_SM2_RESOLUTION });

  useEffect(() => {
    if (!envKey) return;
    const parsed = parseVaultBlock(envKey);
    if (!parsed) return;
    let cancelled = false;
    void tryOpenVaultEnvelopeWithLeasesAsync(parsed)
      .then(next => {
        if (!cancelled) {
          setResolved({ envKey, leaseVer, resolution: next });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolved({ envKey, leaseVer, resolution: LOCKED_SM2_RESOLUTION });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [envKey, leaseVer]);

  if (!envKey || resolved.envKey !== envKey || resolved.leaseVer !== leaseVer) {
    return LOCKED_SM2_RESOLUTION;
  }
  return resolved.resolution;
}

function useOutsideDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, ref, onClose]);
}

function useCopiedFlag(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  function copy(key: string, text: string) {
    if (!text) return;
    void navigator.clipboard?.writeText(text);
    setCopied(key);
    window.setTimeout(() => setCopied(prev => (prev === key ? null : prev)), 1500);
  }
  return [copied, copy];
}

/**
 * Seamless inline secret chip (`••••••••••••` <-> real plaintext in-place).
 * - Browser-level per-key 5-minute lease: unlocking one key automatically reveals all matching
 *   blocks in the current article and across any other article visited within 5 minutes.
 * - Different keys (SM2 or inner per-secret PIN) remain independently locked and expire independently.
 * - On expiry, automatically reverts to `••••••••••••` in-place without page refresh.
 */
export function InlineVaultChip({
  rawToken,
  demo = false,
  onUnwrap,
  onUpdate,
}: {
  rawToken: string;
  demo?: boolean;
  onUnwrap?: (plaintext: string) => void;
  onUpdate?: (nextTokenMarkdown: string) => void;
}) {
  const env = useMemo(() => parseInlineVaultToken(rawToken), [rawToken]);
  const leaseVer = useLeaseVersion();
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const [popMode, setPopMode] = useState<"closed" | "unlock-sm2" | "unlock-pin" | "actions" | "edit">("closed");
  const [passInput, setPassInput] = useState("");
  const [editValue, setEditValue] = useState("");
  const [editCustomPin, setEditCustomPin] = useState("");
  const [showEditVal, setShowEditVal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopiedFlag();

  useOutsideDismiss(popMode !== "closed", wrapRef, () => {
    setPopMode("closed");
    setError(null);
  });

  const resolution = useVaultLeaseResolution(env, leaseVer);

  if (!env) {
    return <code>{rawToken}</code>;
  }

  const opened = resolution.state === "unlocked" ? resolution.secret : null;
  const plainValue = opened
    ? (opened.notes?.trim() || opened.password || opened.username || opened.title || "")
    : "";

  async function handleUnlockSM2(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || !env) return;
    setBusy(true);
    setError(null);
    try {
      const id = await unlockKeySessionQuick(passInput, demo);
      const outer = await openVaultBlockAsync(env, id.privateHex);
      setPassInput("");
      if (isPinLockedPayload(outer)) {
        // Keep checking active PIN leases; only prompt if no matching PIN lease is active
        const nextRes = await tryOpenVaultEnvelopeWithLeasesAsync(env);
        setPopMode(nextRes.state === "unlocked" ? "closed" : "unlock-pin");
      } else {
        setPopMode("closed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "主私钥口令错误或无法解开此密文");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockPin(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || resolution.state !== "locked-pin") return;
    setBusy(true);
    setError(null);
    try {
      await unlockPinLockedPayloadAsync(resolution.outer, passInput);
      registerPinLease(passInput);
      setPassInput("");
      setPopMode("closed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "独立口令错误或密文已损坏");
    } finally {
      setBusy(false);
    }
  }

  function handleChipClick() {
    setError(null);
    if (resolution.state === "locked-sm2") {
      setPopMode(prev => (prev === "unlock-sm2" ? "closed" : "unlock-sm2"));
      return;
    }
    if (resolution.state === "locked-pin") {
      setPopMode(prev => (prev === "unlock-pin" ? "closed" : "unlock-pin"));
      return;
    }
    if (onUpdate || onUnwrap) {
      setPopMode(prev => (prev === "actions" ? "closed" : "actions"));
    } else {
      copy("v", plainValue);
    }
  }

  function openInlineEdit() {
    if (resolution.state !== "unlocked") return;
    setEditValue(plainValue);
    setEditCustomPin(resolution.pin ?? "");
    setShowEditVal(false);
    setError(null);
    setPopMode("edit");
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!env || !onUpdate || resolution.state !== "unlocked") return;
    const nextPlain = editValue.trim();
    if (!nextPlain) {
      setError("内容不能为空（要恢复请点“变回明文”）");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const targetSuite = keySuiteOf(resolution.identity);
      const recipients = loadKnownRecipients(resolution.identity).filter(
        r => (r.suite ?? detectSuiteFromPublicKey(r.publicKey)) === targetSuite,
      );
      const customPin = editCustomPin.trim();
      if (customPin) {
        const { markdown } = await sealInlineVaultTokenWithPinAsync(nextPlain, recipients, customPin, env.title);
        registerPinLease(customPin);
        onUpdate(markdown);
        setPopMode("closed");
        return;
      }
      const { markdown } = await sealInlineVaultTokenAsync(nextPlain, recipients, env.title);
      onUpdate(markdown);
      setPopMode("closed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to encrypt and save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span ref={wrapRef} className="xy-ivault-wrap">
      {resolution.state === "unlocked" ? (
        <span
          role="button"
          tabIndex={0}
          className="xy-ivault-open"
          onClick={handleChipClick}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleChipClick(); } }}
          title={onUpdate || onUnwrap ? "临时授权已生效（5 分钟自动恢复）· 点击操作" : "点击复制"}
        >
          {plainValue}
        </span>
      ) : (
        <button
          type="button"
          className="xy-ivault-btn"
          onClick={handleChipClick}
          title={resolution.state === "locked-pin" ? "已过 SM2 · 点击输入此条独立口令" : env.requiresPin ? "双层加密 · 先解锁 SM2 私钥" : "点击输入密钥解锁查看（5 分钟内跨文章自动生效）"}
          aria-label={`加密内容 ${env.title || ""}，点击解锁`}
        >
          ••••••••••••
        </button>
      )}

      {popMode === "unlock-sm2" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="第一步：解锁 SM2 主私钥">
          <form className="xy-ivault-pop-form" onSubmit={handleUnlockSM2}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder="输入 SM2 主私钥口令或 64 位私钥…"
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "解锁"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">
            {env.requiresPin ? "第 1/2 步：解锁 SM2 主私钥（授权 5 分钟）" : "验证后原地显示原文（授权 5 分钟，跨文章生效）"}
          </span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {popMode === "unlock-pin" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="第二步：输入此条独立口令">
          <form className="xy-ivault-pop-form" onSubmit={handleUnlockPin}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder="输入此密文的专属口令…"
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "确认"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">第 2/2 步：验证后原地显示原文（该口令授权 5 分钟）</span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {popMode === "actions" && resolution.state === "unlocked" && (
        <span className="xy-ivault-tools">
          <button type="button" className="xy-ivault-micro" onClick={() => copy("v", plainValue)}>
            {copied === "v" ? "已复制" : "复制"}
          </button>
          {onUpdate && (
            <button type="button" className="xy-ivault-micro" onClick={openInlineEdit}>
              改写/设口令
            </button>
          )}
          {onUnwrap && (
            <button type="button" className="xy-ivault-micro" onClick={() => { onUnwrap(plainValue); setPopMode("closed"); }}>
              变回明文
            </button>
          )}
        </span>
      )}

      {popMode === "edit" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="编辑加密内容">
          <form onSubmit={handleSaveEdit} style={{ display: "grid", gap: "6px", width: "100%" }}>
            <span className="xy-ivault-pop-form">
              <input
                type={showEditVal ? "text" : "password"}
                className="xy-ivault-pop-input"
                placeholder="密文内容"
                value={editValue}
                onChange={e => setEditValue(e.target.value)}
                autoFocus
              />
              <button type="button" className="xy-ivault-micro" onClick={() => setShowEditVal(v => !v)}>
                {showEditVal ? "隐藏" : "显示"}
              </button>
            </span>
            <span className="xy-ivault-pop-form">
              <input
                type="password"
                className="xy-ivault-pop-input"
                placeholder="附加独立口令（可选，外层仍由 SM2 锁定）"
                value={editCustomPin}
                onChange={e => setEditCustomPin(e.target.value)}
              />
              <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
                {busy ? "…" : "保存"}
              </button>
            </span>
          </form>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * Fenced `xingyu-vault` block rendered whisper-quietly (`🔑 标题：••••••••••••`).
 * When its key lease (5 min independent TTL) is active, renders decrypted content directly in-place
 * without popup or second click; automatically reverts to ciphertext when the lease expires.
 */
export function MarkdownVaultBlock({
  envelope,
  demo = false,
  onUnwrap,
  onUpdate,
}: {
  envelope: VaultBlockEnvelope;
  demo?: boolean;
  onUnwrap?: (plaintextMarkdown: string) => void;
  onUpdate?: (nextFenceMarkdown: string) => void;
}) {
  const leaseVer = useLeaseVersion();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [popMode, setPopMode] = useState<"closed" | "unlock-sm2" | "unlock-pin">("closed");
  const [passInput, setPassInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState<VaultSecretPayload | null>(null);
  const [editCustomPin, setEditCustomPin] = useState("");
  const [showEditPwd, setShowEditPwd] = useState(false);
  const [copiedKey, copy] = useCopiedFlag();

  useOutsideDismiss(popMode !== "closed", wrapRef, () => {
    setPopMode("closed");
    setError(null);
  });

  const resolution = useVaultLeaseResolution(envelope, leaseVer);

  const opened = resolution.state === "unlocked" ? resolution.secret : null;

  const isMultiField = Boolean(
    opened && (
      opened.username ||
      opened.url ||
      (opened.fields && opened.fields.length > 0) ||
      (opened.notes && opened.notes.includes("\n"))
    ),
  );
  const singleInlineValue = opened && !isMultiField
    ? (opened.password || opened.notes?.trim() || "")
    : "";

  async function handleUnlockSM2(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const id = await unlockKeySessionQuick(passInput, demo);
      const outer = await openVaultBlockAsync(envelope, id.privateHex);
      setPassInput("");
      if (isPinLockedPayload(outer)) {
        const nextRes = await tryOpenVaultEnvelopeWithLeasesAsync(envelope);
        setPopMode(nextRes.state === "unlocked" ? "closed" : "unlock-pin");
      } else {
        setPopMode("closed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "主私钥口令错误或无法解开此密文");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockPin(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || resolution.state !== "locked-pin") return;
    setBusy(true);
    setError(null);
    try {
      await unlockPinLockedPayloadAsync(resolution.outer, passInput);
      registerPinLease(passInput);
      setPassInput("");
      setPopMode("closed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "独立口令错误或密文已损坏");
    } finally {
      setBusy(false);
    }
  }

  function handleDotsClick() {
    setError(null);
    if (resolution.state === "locked-sm2") {
      setPopMode(prev => (prev === "unlock-sm2" ? "closed" : "unlock-sm2"));
      return;
    }
    if (resolution.state === "locked-pin") {
      setPopMode(prev => (prev === "unlock-pin" ? "closed" : "unlock-pin"));
    }
  }

  function startEdit() {
    if (resolution.state !== "unlocked") return;
    const sec = resolution.secret;
    setEditDraft({
      title: sec.title || envelope.title || "",
      username: sec.username || "",
      password: sec.password || "",
      url: sec.url || "",
      notes: sec.notes || "",
      fields: sec.fields ? [...sec.fields] : [],
    });
    setEditCustomPin(resolution.pin ?? "");
    setShowEditPwd(false);
    setEditing(true);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editDraft || !onUpdate || resolution.state !== "unlocked") return;
    const cleanPayload: VaultSecretPayload = {
      title: editDraft.title.trim() || envelope.title || "加密凭据",
      ...(editDraft.username?.trim() ? { username: editDraft.username.trim() } : {}),
      ...(editDraft.password?.trim() ? { password: editDraft.password.trim() } : {}),
      ...(editDraft.url?.trim() ? { url: editDraft.url.trim() } : {}),
      ...(editDraft.notes?.trim() ? { notes: editDraft.notes.trim() } : {}),
      ...(editDraft.fields && editDraft.fields.length > 0 ? { fields: editDraft.fields } : {}),
    };
    const nextMode = cleanPayload.username || cleanPayload.password || cleanPayload.url ? "credentials" : "text";
    setBusy(true);
    setError(null);
    try {
      const targetSuite = keySuiteOf(resolution.identity);
      const recipients = loadKnownRecipients(resolution.identity).filter(
        r => (r.suite ?? detectSuiteFromPublicKey(r.publicKey)) === targetSuite,
      );
      const customPin = editCustomPin.trim();
      if (customPin) {
        const nextEnv = await sealVaultBlockWithPinAsync(cleanPayload, recipients, customPin, {
          publicTitle: cleanPayload.title,
          hint: envelope.hint,
          mode: nextMode,
        });
        registerPinLease(customPin);
        onUpdate("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
        setEditing(false);
        return;
      }
      const nextEnv = await sealVaultBlockAsync(cleanPayload, recipients, {
        publicTitle: cleanPayload.title,
        hint: envelope.hint,
        mode: nextMode,
      });
      onUpdate("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to encrypt and save");
    } finally {
      setBusy(false);
    }
  }

  const expanded = Boolean(editing || (opened && isMultiField));

  return (
    <div ref={wrapRef} className={`xy-vault${expanded ? " is-expanded" : ""}`} data-testid="markdown-vault-block">
      <div className="xy-vault-bar">
        <div className="xy-vault-bar-left">
          <span className="xy-vault-label">🔑 {opened?.title || envelope.title || "加密内容"}：</span>
          {opened && singleInlineValue && !editing ? (
            <span className="xy-ivault-open" title="临时授权已生效（5 分钟自动恢复为密文）">
              {singleInlineValue}
            </span>
          ) : !opened ? (
            <button
              type="button"
              className="xy-ivault-btn"
              onClick={handleDotsClick}
              title={resolution.state === "locked-pin" ? "已过 SM2 · 点击输入此条独立口令" : envelope.requiresPin ? "双层加密 · 先解锁 SM2 私钥" : "点击解锁 SM2 私钥查看"}
            >
              ••••••••••••
            </button>
          ) : null}
        </div>

        {opened && (
          <div className="xy-vault-actions">
            {singleInlineValue && (
              <button type="button" className="xy-vault-btn" onClick={() => copy("inline", singleInlineValue)}>
                {copiedKey === "inline" ? "已复制" : "复制"}
              </button>
            )}
            {onUpdate && !editing && (
              <button type="button" className="xy-vault-btn" onClick={startEdit}>
                改写/设口令
              </button>
            )}
            {onUnwrap && (
              <button type="button" className="xy-vault-btn" onClick={() => onUnwrap(vaultSecretToMarkdown(opened))}>
                变回明文
              </button>
            )}
          </div>
        )}
      </div>

      {popMode === "unlock-sm2" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="第一步：解锁 SM2 主私钥">
          <form className="xy-ivault-pop-form" onSubmit={handleUnlockSM2}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder="输入 SM2 主私钥口令或 64 位私钥…"
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "解锁"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">
            {envelope.requiresPin ? "第 1/2 步：解锁 SM2 主私钥（授权 5 分钟）" : "验证后原地显示原文（授权 5 分钟，跨文章生效）"}
          </span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {popMode === "unlock-pin" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="第二步：输入此条独立口令">
          <form className="xy-ivault-pop-form" onSubmit={handleUnlockPin}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder="输入此密文的专属口令…"
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "确认"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">第 2/2 步：验证后原地显示原文（该口令授权 5 分钟）</span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {editing && editDraft && opened && (
        <form className="xy-vault-form is-stacked" onSubmit={handleSaveEdit}>
          <div className="xy-vault-form-row">
            <input
              type="text"
              placeholder="标签名"
              value={editDraft.title}
              onChange={e => setEditDraft(d => (d ? { ...d, title: e.target.value } : d))}
            />
            {(editDraft.username || editDraft.password || envelope.mode === "credentials") && (
              <input
                type="text"
                placeholder="账号（可选）"
                value={editDraft.username ?? ""}
                onChange={e => setEditDraft(d => (d ? { ...d, username: e.target.value } : d))}
              />
            )}
          </div>
          {(editDraft.password || editDraft.username || envelope.mode === "credentials") && (
            <div className="xy-vault-form-row">
              <input
                type={showEditPwd ? "text" : "password"}
                placeholder="密钥 / 密码"
                value={editDraft.password ?? ""}
                onChange={e => setEditDraft(d => (d ? { ...d, password: e.target.value } : d))}
              />
              <button type="button" className="xy-vault-btn" onClick={() => setShowEditPwd(v => !v)}>
                {showEditPwd ? "隐藏" : "显示"}
              </button>
            </div>
          )}
          <textarea
            rows={editDraft.notes && editDraft.notes.includes("\n") ? 4 : 2}
            placeholder="加密正文 / 备注"
            value={editDraft.notes ?? ""}
            onChange={e => setEditDraft(d => (d ? { ...d, notes: e.target.value } : d))}
          />
          <input
            type="password"
            placeholder="附加独立口令（可选；外层始终受 SM2 主私钥保护）"
            value={editCustomPin}
            onChange={e => setEditCustomPin(e.target.value)}
          />
          <div className="xy-vault-actions">
            <button type="submit" className="xy-vault-btn is-primary" disabled={busy}>
              {busy ? "…" : "保存密文"}
            </button>
            <button type="button" className="xy-vault-btn" onClick={() => setEditing(false)}>取消</button>
          </div>
        </form>
      )}

      {opened && !editing && isMultiField && (
        <div className="xy-vault-open-body">
          <div className="xy-vault-rows">
            {opened.username && (
              <div className="xy-vault-row">
                <span className="xy-vault-row-label">账号</span>
                <code className="xy-vault-row-val">{opened.username}</code>
                <div className="xy-vault-row-ops">
                  <button type="button" className="xy-vault-mini-btn" onClick={() => copy("u", opened.username || "")}>
                    {copiedKey === "u" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            )}
            {opened.password && (
              <div className="xy-vault-row">
                <span className="xy-vault-row-label">密码</span>
                <code className="xy-vault-row-val">{opened.password}</code>
                <div className="xy-vault-row-ops">
                  <button type="button" className="xy-vault-mini-btn" onClick={() => copy("p", opened.password || "")}>
                    {copiedKey === "p" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            )}
            {opened.url && (
              <div className="xy-vault-row">
                <span className="xy-vault-row-label">地址</span>
                <span className="xy-vault-row-val">{opened.url}</span>
                <div className="xy-vault-row-ops">
                  <button type="button" className="xy-vault-mini-btn" onClick={() => copy("url", opened.url || "")}>
                    {copiedKey === "url" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            )}
            {(opened.fields ?? []).map((f, idx) => (
              <div className="xy-vault-row" key={`${f.label}-${idx}`}>
                <span className="xy-vault-row-label">{f.label}</span>
                <code className="xy-vault-row-val">{f.value}</code>
                <div className="xy-vault-row-ops">
                  <button type="button" className="xy-vault-mini-btn" onClick={() => copy(`f-${idx}`, f.value)}>
                    {copiedKey === `f-${idx}` ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            ))}
            {opened.notes && (
              <pre className="xy-vault-prose">{opened.notes}</pre>
            )}
          </div>
        </div>
      )}

      {error && popMode === "closed" && <p className="xy-vault-err">{error}</p>}
    </div>
  );
}

export default MarkdownVaultBlock;
