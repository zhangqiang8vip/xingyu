"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { loadKnownRecipients, unlockKeySessionQuick } from "../crypto/client-sync";
import {
  getUnlockedKeySession,
  isPassphraseVault,
  openVaultBlock,
  openVaultBlockWithPassphrase,
  parseInlineVaultToken,
  sealInlineVaultToken,
  sealInlineVaultTokenWithPassphrase,
  sealVaultBlock,
  sealVaultBlockWithPassphrase,
  setUnlockedKeySession,
  subscribeKeySession,
  vaultSecretToMarkdown,
  type UnlockedKeyIdentity,
  type VaultBlockEnvelope,
  type VaultSecretPayload,
} from "../crypto/vault";
import "./vault.css";

function useKeySession(): UnlockedKeyIdentity | null {
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  useEffect(() => subscribeKeySession(() => setSession(getUnlockedKeySession())), []);
  return session;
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
 * Seamless inline secret chip (`••••••••••••`) rendered right inside flowing prose.
 * Supports BOTH account SM2 master key AND per-secret independent passphrases (`PBKDF2-HMAC-SM3 + SM4-CTR-SM3`).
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
  const keySession = useKeySession();
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const [popMode, setPopMode] = useState<"closed" | "unlock" | "edit">("closed");
  const [revealed, setRevealed] = useState(false);
  const [passInput, setPassInput] = useState("");
  const [passOpened, setPassOpened] = useState<VaultSecretPayload | null>(null);
  const [verifiedPass, setVerifiedPass] = useState("");
  const [editValue, setEditValue] = useState("");
  const [editCustomPass, setEditCustomPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopiedFlag();

  useOutsideDismiss(popMode !== "closed", wrapRef, () => {
    setPopMode("closed");
    setError(null);
  });

  const usesCustomPass = Boolean(env && isPassphraseVault(env));

  const sessionOpened = useMemo<VaultSecretPayload | null>(() => {
    if (!env || usesCustomPass || !keySession) return null;
    try {
      return openVaultBlock(env, keySession.privateHex);
    } catch {
      return null;
    }
  }, [env, usesCustomPass, keySession]);

  const opened = usesCustomPass ? passOpened : sessionOpened;

  if (!env) {
    return <code>{rawToken}</code>;
  }

  const plainValue = opened
    ? (opened.notes?.trim() || opened.password || opened.username || opened.title || "")
    : "";

  async function handleQuickUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || !env) return;
    setBusy(true);
    setError(null);
    try {
      if (usesCustomPass) {
        const dec = openVaultBlockWithPassphrase(env, passInput);
        setPassOpened(dec);
        setVerifiedPass(passInput);
      } else {
        const id = await unlockKeySessionQuick(passInput, demo);
        openVaultBlock(env, id.privateHex);
      }
      setPassInput("");
      setPopMode("closed");
      setRevealed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "口令错误或无法解开此密文");
    } finally {
      setBusy(false);
    }
  }

  function handleHide() {
    setRevealed(false);
    setPopMode("closed");
    if (usesCustomPass) {
      setPassOpened(null);
      setVerifiedPass("");
    }
  }

  function handleChipClick() {
    setError(null);
    if (opened) {
      if (revealed) handleHide();
      else setRevealed(true);
      return;
    }
    setPopMode(prev => (prev === "unlock" ? "closed" : "unlock"));
  }

  function openInlineEdit() {
    setEditValue(plainValue);
    setEditCustomPass(verifiedPass);
    setError(null);
    setPopMode("edit");
  }

  function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!env || !onUpdate) return;
    const nextPlain = editValue.trim();
    if (!nextPlain) {
      setError("内容不能为空（要恢复请点“变回明文”）");
      return;
    }
    const customPass = editCustomPass.trim();
    if (customPass) {
      const { markdown } = sealInlineVaultTokenWithPassphrase(nextPlain, customPass, env.title);
      onUpdate(markdown);
      setPopMode("closed");
      setPassOpened(null);
      setVerifiedPass("");
      setRevealed(false);
      return;
    }
    if (!keySession) {
      setError("未解锁主私钥：请保留或填写独立口令");
      return;
    }
    const { markdown } = sealInlineVaultToken(nextPlain, loadKnownRecipients(keySession), env.title);
    onUpdate(markdown);
    setPopMode("closed");
    setPassOpened(null);
    setVerifiedPass("");
    setRevealed(true);
  }

  return (
    <span ref={wrapRef} className="xy-ivault-wrap">
      {revealed && opened ? (
        <>
          <button
            type="button"
            className="xy-ivault-open"
            onClick={handleChipClick}
            title="点击重新掩码隐藏"
          >
            {plainValue}
          </button>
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
              <button type="button" className="xy-ivault-micro" onClick={() => onUnwrap(plainValue)}>
                变回明文
              </button>
            )}
            <button type="button" className="xy-ivault-micro" onClick={handleHide}>
              隐藏
            </button>
            {!usesCustomPass && keySession && (
              <button
                type="button"
                className="xy-ivault-micro"
                onClick={() => { setUnlockedKeySession(null); handleHide(); }}
                title="锁定主私钥后，再点任意密文都需要重新验口令"
              >
                🔒 锁主私钥
              </button>
            )}
          </span>
        </>
      ) : (
        <button
          type="button"
          className="xy-ivault-btn"
          onClick={handleChipClick}
          title={usesCustomPass ? "已设独立口令 · 点击输入密码查看" : "点击输入口令或查看"}
          aria-label={`加密内容 ${env.title || ""}，点击查看`}
        >
          ••••••••••••
        </button>
      )}

      {popMode === "unlock" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="输入解锁口令">
          <form className="xy-ivault-pop-form" onSubmit={handleQuickUnlock}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder={usesCustomPass ? "输入这条密文的独立口令…" : "输入私钥口令或贴入 SM2 私钥…"}
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "确认"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">
            {usesCustomPass ? "此密文使用独立口令（与主私钥隔离），回车查看" : "回车即可原地变回明文查看"}
          </span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {popMode === "edit" && (
        <span className="xy-ivault-pop" role="dialog" aria-label="编辑加密内容">
          <form onSubmit={handleSaveEdit} style={{ display: "grid", gap: "6px", width: "100%" }}>
            <input
              type="text"
              className="xy-ivault-pop-input"
              placeholder="密文内容"
              value={editValue}
              onChange={e => setEditValue(e.target.value)}
              autoFocus
            />
            <span className="xy-ivault-pop-form">
              <input
                type="password"
                className="xy-ivault-pop-input"
                placeholder="独立口令（可选，留空用主私钥）"
                value={editCustomPass}
                onChange={e => setEditCustomPass(e.target.value)}
              />
              <button type="submit" className="xy-ivault-pop-go">保存</button>
            </span>
          </form>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * Fenced `xingyu-vault` block rendered whisper-quietly (`🔑 标题：••••••••••••`)
 * supporting BOTH SM2 master key AND independent per-secret passphrases.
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
  const keySession = useKeySession();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [popOpen, setPopOpen] = useState(false);
  const [passInput, setPassInput] = useState("");
  const [passOpened, setPassOpened] = useState<VaultSecretPayload | null>(null);
  const [verifiedPass, setVerifiedPass] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState<VaultSecretPayload | null>(null);
  const [editCustomPass, setEditCustomPass] = useState("");
  const [copiedKey, copy] = useCopiedFlag();

  useOutsideDismiss(popOpen, wrapRef, () => {
    setPopOpen(false);
    setError(null);
  });

  const usesCustomPass = isPassphraseVault(envelope);

  const sessionOpened = useMemo<VaultSecretPayload | null>(() => {
    if (usesCustomPass || !keySession) return null;
    try {
      return openVaultBlock(envelope, keySession.privateHex);
    } catch {
      return null;
    }
  }, [envelope, usesCustomPass, keySession]);

  const opened = usesCustomPass ? passOpened : sessionOpened;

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

  async function handleUnlockSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!passInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (usesCustomPass) {
        const dec = openVaultBlockWithPassphrase(envelope, passInput);
        setPassOpened(dec);
        setVerifiedPass(passInput);
      } else {
        const id = await unlockKeySessionQuick(passInput, demo);
        openVaultBlock(envelope, id.privateHex);
      }
      setPassInput("");
      setPopOpen(false);
      setRevealed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "口令错误或无法解开此密文");
    } finally {
      setBusy(false);
    }
  }

  function handleHide() {
    setRevealed(false);
    setEditing(false);
    if (usesCustomPass) {
      setPassOpened(null);
      setVerifiedPass("");
    }
  }

  function handleDotsClick() {
    setError(null);
    if (opened) {
      if (revealed) handleHide();
      else setRevealed(true);
      return;
    }
    setPopOpen(v => !v);
  }

  function startEdit() {
    if (!opened) return;
    setEditDraft({
      title: opened.title || envelope.title || "",
      username: opened.username || "",
      password: opened.password || "",
      url: opened.url || "",
      notes: opened.notes || "",
      fields: opened.fields ? [...opened.fields] : [],
    });
    setEditCustomPass(verifiedPass);
    setEditing(true);
    setRevealed(true);
  }

  function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editDraft || !onUpdate) return;
    const cleanPayload: VaultSecretPayload = {
      title: editDraft.title.trim() || envelope.title || "加密凭据",
      ...(editDraft.username?.trim() ? { username: editDraft.username.trim() } : {}),
      ...(editDraft.password?.trim() ? { password: editDraft.password.trim() } : {}),
      ...(editDraft.url?.trim() ? { url: editDraft.url.trim() } : {}),
      ...(editDraft.notes?.trim() ? { notes: editDraft.notes.trim() } : {}),
      ...(editDraft.fields && editDraft.fields.length > 0 ? { fields: editDraft.fields } : {}),
    };
    const nextMode = cleanPayload.username || cleanPayload.password || cleanPayload.url ? "credentials" : "text";
    const customPass = editCustomPass.trim();
    if (customPass) {
      const nextEnv = sealVaultBlockWithPassphrase(cleanPayload, customPass, {
        publicTitle: cleanPayload.title,
        hint: envelope.hint,
        mode: nextMode,
      });
      onUpdate("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
      handleHide();
      return;
    }
    if (!keySession) {
      setError("未解锁主私钥：请保留或填写独立口令");
      return;
    }
    const nextEnv = sealVaultBlock(cleanPayload, loadKnownRecipients(keySession), {
      publicTitle: cleanPayload.title,
      hint: envelope.hint,
      mode: nextMode,
    });
    onUpdate("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
    setEditing(false);
    setPassOpened(null);
    setVerifiedPass("");
  }

  const expanded = Boolean(editing || (revealed && opened && isMultiField));

  return (
    <div ref={wrapRef} className={`xy-vault${expanded ? " is-expanded" : ""}`} data-testid="markdown-vault-block">
      <div className="xy-vault-bar">
        <div className="xy-vault-bar-left">
          <span className="xy-vault-label">🔑 {opened?.title || envelope.title || "加密内容"}：</span>
          {revealed && opened && singleInlineValue && !editing ? (
            <button
              type="button"
              className="xy-ivault-open"
              onClick={handleHide}
              title="点击重新隐藏为密文"
            >
              {singleInlineValue}
            </button>
          ) : (
            <button
              type="button"
              className="xy-ivault-btn"
              onClick={handleDotsClick}
              title={usesCustomPass ? "独立口令密文 · 点击输入密码" : opened ? "点击显隐明文" : "点击输入口令解开"}
            >
              ••••••••••••
            </button>
          )}
        </div>

        {revealed && opened && (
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
            <button type="button" className="xy-vault-btn" onClick={handleHide}>
              隐藏
            </button>
            {!usesCustomPass && keySession && (
              <button
                type="button"
                className="xy-vault-btn"
                onClick={() => { setUnlockedKeySession(null); handleHide(); }}
              >
                🔒 锁主私钥
              </button>
            )}
          </div>
        )}
      </div>

      {popOpen && !opened && (
        <span className="xy-ivault-pop" role="dialog" aria-label="输入解锁口令">
          <form className="xy-ivault-pop-form" onSubmit={handleUnlockSubmit}>
            <input
              type="password"
              className="xy-ivault-pop-input"
              placeholder={usesCustomPass ? "输入这条密文的独立口令…" : "输入私钥口令或贴入私钥…"}
              value={passInput}
              onChange={e => setPassInput(e.target.value)}
              autoFocus
            />
            <button type="submit" className="xy-ivault-pop-go" disabled={busy}>
              {busy ? "…" : "确认"}
            </button>
          </form>
          <span className="xy-ivault-pop-hint">
            {usesCustomPass ? "此密文使用独立口令，回车解锁" : "回车即可变回明文"}
          </span>
          {error && <span className="xy-ivault-pop-err">{error}</span>}
        </span>
      )}

      {editing && editDraft && (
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
            <input
              type="text"
              placeholder="密钥 / 密码"
              value={editDraft.password ?? ""}
              onChange={e => setEditDraft(d => (d ? { ...d, password: e.target.value } : d))}
            />
          )}
          <textarea
            rows={editDraft.notes && editDraft.notes.includes("\n") ? 4 : 2}
            placeholder="加密正文 / 备注"
            value={editDraft.notes ?? ""}
            onChange={e => setEditDraft(d => (d ? { ...d, notes: e.target.value } : d))}
          />
          <input
            type="password"
            placeholder="独立口令（可选，设后每条独立密码、每次都要验密；留空用主私钥）"
            value={editCustomPass}
            onChange={e => setEditCustomPass(e.target.value)}
          />
          <div className="xy-vault-actions">
            <button type="submit" className="xy-vault-btn is-primary">保存密文</button>
            <button type="button" className="xy-vault-btn" onClick={() => setEditing(false)}>取消</button>
          </div>
        </form>
      )}

      {revealed && opened && !editing && isMultiField && (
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

      {error && !popOpen && <p className="xy-vault-err">{error}</p>}
    </div>
  );
}

export default MarkdownVaultBlock;
