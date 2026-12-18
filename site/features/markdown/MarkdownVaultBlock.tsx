"use client";

import { useState, useSyncExternalStore } from "react";
import { unlockLocalOrCloudKey, importPrivateKeyBackup } from "@/features/crypto/client-sync";
import { sm2Fingerprint } from "@/features/crypto/sm2";
import {
  getUnlockedKeySession,
  openVaultBlock,
  sealVaultBlock,
  subscribeKeySession,
  vaultSecretToMarkdown,
  type VaultBlockEnvelope,
  type VaultSecretPayload,
} from "@/features/crypto/vault";
import "./vault.css";

const subscribeNoop = subscribeKeySession;

export default function MarkdownVaultBlock({
  envelope,
  onUnwrap,
  onUpdate,
}: {
  envelope: VaultBlockEnvelope;
  onUnwrap?: (plaintextMarkdown: string) => void;
  onUpdate?: (nextFenceMarkdown: string) => void;
}) {
  const keySession = useSyncExternalStore(subscribeNoop, getUnlockedKeySession, () => null);
  const [passphrase, setPassphrase] = useState("");
  const [rawPrivInput, setRawPrivInput] = useState("");
  const [unlockMode, setUnlockMode] = useState<"idle" | "passphrase" | "import">("idle");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState("");
  const [locallyLocked, setLocallyLocked] = useState(false);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editUser, setEditUser] = useState("");
  const [editPass, setEditPass] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editNotes, setEditNotes] = useState("");

  let opened: VaultSecretPayload | null = null;
  let keyMismatch = false;
  if (keySession && !locallyLocked) {
    try {
      opened = openVaultBlock(envelope, keySession.privateHex);
    } catch {
      keyMismatch = true;
    }
  }

  async function unlockByPassphrase(e: React.FormEvent) {
    e.preventDefault();
    if (!passphrase.trim() || unlockBusy) return;
    setUnlockBusy(true);
    setError("");
    try {
      await unlockLocalOrCloudKey(passphrase.trim());
      setLocallyLocked(false);
      setUnlockMode("idle");
      setPassphrase("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "口令错误或未找到本机私钥");
    } finally {
      setUnlockBusy(false);
    }
  }

  async function unlockByImport(e: React.FormEvent) {
    e.preventDefault();
    if (!rawPrivInput.trim() || !passphrase.trim() || unlockBusy) return;
    setUnlockBusy(true);
    setError("");
    try {
      await importPrivateKeyBackup(rawPrivInput.trim(), passphrase.trim(), false);
      setLocallyLocked(false);
      setUnlockMode("idle");
      setRawPrivInput("");
      setPassphrase("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "私钥或保护口令格式错误");
    } finally {
      setUnlockBusy(false);
    }
  }

  async function copyValue(key: string, val: string) {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(cur => (cur === key ? "" : cur)), 1600);
    } catch {
      setError("剪贴板写入受限");
    }
  }

  function startInlineEdit() {
    if (!opened) return;
    setEditTitle(opened.title || envelope.title);
    setEditUser(opened.username ?? "");
    setEditPass(opened.password ?? "");
    setEditUrl(opened.url ?? "");
    setEditNotes(opened.notes ?? "");
    setEditing(true);
  }

  function saveInlineEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!keySession || !onUpdate) return;
    const recipients = [
      {
        kid: keySession.kid,
        publicKey: keySession.publicHex,
        fingerprint: sm2Fingerprint(keySession.publicHex),
        label: keySession.label,
      },
    ];
    const cleanTitle = editTitle.trim() || "加密凭据";
    const isSingleSecret = Boolean(!editUser.trim() && !editUrl.trim() && !(opened?.fields?.length));
    const nextEnv = sealVaultBlock(
      {
        title: cleanTitle,
        ...(editUser.trim() ? { username: editUser.trim() } : {}),
        ...(editPass ? { password: editPass } : {}),
        ...(editUrl.trim() ? { url: editUrl.trim() } : {}),
        ...(editNotes.trim() ? { notes: editNotes.trim() } : {}),
        ...(opened?.fields?.length ? { fields: opened.fields } : {}),
      },
      recipients,
      { publicTitle: cleanTitle, mode: isSingleSecret && !editPass ? "text" : "credentials" },
    );
    const snippet = "```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```";
    onUpdate(snippet);
    setEditing(false);
  }

  const singleSecretValue = opened && !opened.username && !opened.url && !(opened.fields?.length)
    ? (opened.password && !opened.notes ? opened.password : opened.notes && !opened.password ? opened.notes : null)
    : null;
  const singleRevealed = Boolean(revealed["single"]);

  return (
    <section
      className={opened ? "xy-vault is-unlocked" : "xy-vault is-locked"}
      aria-label={`国密私密凭据组件 ${envelope.title}`}
    >
      <div className="xy-vault-bar">
        <div className="xy-vault-bar-left">
          <span className="xy-vault-lock-icon" aria-hidden="true">
            {opened ? "🔓" : "🔒"}
          </span>
          <strong className="xy-vault-title" title={`SM2 · SM4-CTR-SM3 (${envelope.kid})`}>
            {opened ? opened.title : envelope.title}
          </strong>
          {(!opened || (singleSecretValue !== null && !singleRevealed)) && (
            <span className="xy-vault-dots" aria-hidden="true">••••••••••••</span>
          )}
          {opened && singleSecretValue !== null && singleRevealed && !singleSecretValue.includes("\n") && (
            <code className="xy-vault-inline-val">{singleSecretValue}</code>
          )}
        </div>

        <div className="xy-vault-actions">
          {opened ? (
            <>
              {singleSecretValue !== null && (
                <>
                  <button
                    type="button"
                    className="xy-vault-btn"
                    onClick={() => setRevealed(r => ({ ...r, single: !r.single }))}
                  >
                    {singleRevealed ? "隐藏" : "显示"}
                  </button>
                  <button
                    type="button"
                    className="xy-vault-btn"
                    onClick={() => void copyValue("single", singleSecretValue)}
                  >
                    {copiedKey === "single" ? "已复制" : "复制"}
                  </button>
                </>
              )}
              {onUpdate && !editing && (
                <button type="button" className="xy-vault-btn" onClick={startInlineEdit}>
                  编辑
                </button>
              )}
              {onUnwrap && (
                <button
                  type="button"
                  className="xy-vault-btn"
                  title="解密还原为普通 Markdown 段落"
                  onClick={() => {
                    if (window.confirm(`确定将「${opened!.title}」拆回普通明文段落吗？`)) {
                      onUnwrap(vaultSecretToMarkdown(opened!));
                    }
                  }}
                >
                  拆明文
                </button>
              )}
              <button type="button" className="xy-vault-btn is-subtle" onClick={() => setLocallyLocked(true)}>
                上锁
              </button>
            </>
          ) : keyMismatch ? (
            <button type="button" className="xy-vault-btn is-primary" onClick={() => setUnlockMode("import")}>
              切换私钥
            </button>
          ) : locallyLocked && keySession ? (
            <button type="button" className="xy-vault-btn is-primary" onClick={() => setLocallyLocked(false)}>
              解锁查看
            </button>
          ) : (
            <>
              <button
                type="button"
                className="xy-vault-btn is-primary"
                onClick={() => {
                  setLocallyLocked(false);
                  setUnlockMode(unlockMode === "passphrase" ? "idle" : "passphrase");
                }}
              >
                解锁
              </button>
              <button
                type="button"
                className="xy-vault-btn"
                onClick={() => setUnlockMode(unlockMode === "import" ? "idle" : "import")}
              >
                导入私钥
              </button>
            </>
          )}
        </div>
      </div>

      {!opened && unlockMode === "passphrase" && (
        <form className="xy-vault-form" onSubmit={unlockByPassphrase}>
          <input
            type="password"
            value={passphrase}
            onChange={e => setPassphrase(e.target.value)}
            placeholder="输入私钥保护口令…"
            autoComplete="current-password"
            required
          />
          <button type="submit" className="xy-vault-btn is-primary" disabled={unlockBusy}>
            {unlockBusy ? "解锁中…" : "确认"}
          </button>
        </form>
      )}

      {!opened && unlockMode === "import" && (
        <form className="xy-vault-form is-stacked" onSubmit={unlockByImport}>
          <textarea
            rows={2}
            value={rawPrivInput}
            onChange={e => setRawPrivInput(e.target.value)}
            placeholder="粘贴 .xingyu-key.json 或 64 位 SM2 私钥"
            required
          />
          <div className="xy-vault-form-row">
            <input
              type="password"
              value={passphrase}
              onChange={e => setPassphrase(e.target.value)}
              placeholder="备份解锁口令（或新本机锁口令）"
              required
            />
            <button type="submit" className="xy-vault-btn is-primary" disabled={unlockBusy}>
              {unlockBusy ? "验证中…" : "导入并解锁"}
            </button>
          </div>
        </form>
      )}

      {!opened && keyMismatch && (
        <p className="xy-vault-err" role="alert">当前私钥与该加密卡片不匹配，请导入对应 SM2 私钥。</p>
      )}
      {error && <p className="xy-vault-err" role="alert">{error}</p>}

      {opened && editing && (
        <form className="xy-vault-form is-stacked" style={{ marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--line, rgba(15,23,42,.12))" }} onSubmit={saveInlineEdit}>
          <div className="xy-vault-form-row">
            <input value={editTitle} onChange={e => setEditTitle(e.target.value)} placeholder="卡片标题" required />
            <input value={editPass} onChange={e => setEditPass(e.target.value)} placeholder="密码 / 密钥（可选）" />
          </div>
          {(editUser || editUrl || opened.username || opened.url) && (
            <div className="xy-vault-form-row">
              <input value={editUser} onChange={e => setEditUser(e.target.value)} placeholder="账号 / 用户名" />
              <input value={editUrl} onChange={e => setEditUrl(e.target.value)} placeholder="访问地址" />
            </div>
          )}
          {(editNotes || !editPass) && (
            <textarea rows={2} value={editNotes} onChange={e => setEditNotes(e.target.value)} placeholder="私密正文或备注" />
          )}
          <div className="xy-vault-actions" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="xy-vault-btn" onClick={() => setEditing(false)}>取消</button>
            <button type="submit" className="xy-vault-btn is-primary">加密更新</button>
          </div>
        </form>
      )}

      {opened && !editing && singleSecretValue !== null && singleRevealed && singleSecretValue.includes("\n") && (
        <div className="xy-vault-open-body">
          <pre className="xy-vault-prose">{singleSecretValue}</pre>
        </div>
      )}

      {opened && !editing && singleSecretValue === null && (
        <div className="xy-vault-open-body">
          <div className="xy-vault-rows">
            {opened.username && (
              <VaultDataRow
                label="账号"
                value={opened.username}
                secret={false}
                revealed={true}
                copied={copiedKey === "username"}
                onToggleReveal={() => {}}
                onCopy={() => void copyValue("username", opened!.username!)}
              />
            )}
            {opened.password && (
              <VaultDataRow
                label="密码"
                value={opened.password}
                secret={true}
                revealed={Boolean(revealed["password"])}
                copied={copiedKey === "password"}
                onToggleReveal={() => setRevealed(r => ({ ...r, password: !r.password }))}
                onCopy={() => void copyValue("password", opened!.password!)}
              />
            )}
            {opened.url && (
              <VaultDataRow
                label="地址"
                value={opened.url}
                secret={false}
                revealed={true}
                copied={copiedKey === "url"}
                onToggleReveal={() => {}}
                onCopy={() => void copyValue("url", opened!.url!)}
              />
            )}
            {(opened.fields ?? []).map((f, idx) => {
              const fk = `f-${idx}`;
              const isSecret = f.secret !== false;
              return (
                <VaultDataRow
                  key={fk}
                  label={f.label || `字段 ${idx + 1}`}
                  value={f.value}
                  secret={isSecret}
                  revealed={!isSecret || Boolean(revealed[fk])}
                  copied={copiedKey === fk}
                  onToggleReveal={() => setRevealed(r => ({ ...r, [fk]: !r[fk] }))}
                  onCopy={() => void copyValue(fk, f.value)}
                />
              );
            })}
          </div>
          {opened.notes && (
            <div style={{ marginTop: 6 }}>
              <pre className="xy-vault-prose">{opened.notes}</pre>
            </div>
          )}
        </div>
      )}

    </section>
  );
}

function VaultDataRow({
  label,
  value,
  secret,
  revealed,
  copied,
  onToggleReveal,
  onCopy,
}: {
  label: string;
  value: string;
  secret: boolean;
  revealed: boolean;
  copied: boolean;
  onToggleReveal: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="xy-vault-row">
      <span className="xy-vault-row-label">{label}</span>
      <code className="xy-vault-row-val">
        {secret && !revealed ? "•".repeat(Math.min(16, Math.max(8, value.length))) : value}
      </code>
      <div className="xy-vault-row-ops">
        {secret && (
          <button type="button" className="xy-vault-mini-btn" onClick={onToggleReveal}>
            {revealed ? "隐藏" : "显示"}
          </button>
        )}
        <button type="button" className="xy-vault-mini-btn" onClick={onCopy}>
          {copied ? "已复制" : "复制"}
        </button>
      </div>
    </div>
  );
}
