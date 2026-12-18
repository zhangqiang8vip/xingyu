"use client";

import { useState, useSyncExternalStore } from "react";
import { unlockLocalOrCloudKey, importPrivateKeyBackup } from "@/features/crypto/client-sync";
import {
  getUnlockedKeySession,
  openVaultBlock,
  setUnlockedKeySession,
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
}: {
  envelope: VaultBlockEnvelope;
  onUnwrap?: (plaintextMarkdown: string) => void;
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
      window.setTimeout(() => setCopiedKey(cur => (cur === key ? "" : cur)), 1800);
    } catch {
      setError("剪贴板写入受限");
    }
  }

  const fpLabel = envelope.recipients[0]?.fp?.slice(0, 8) || envelope.kid.slice(0, 10);

  return (
    <section
      className={opened ? "xy-vault is-unlocked" : "xy-vault is-locked"}
      aria-label={`国密私密凭据组件 ${envelope.title}`}
    >
      <header className="xy-vault-head">
        <div className="xy-vault-brand">
          <span className="xy-vault-lock-icon" aria-hidden="true">
            {opened ? "🔓" : "🔐"}
          </span>
          <div>
            <strong className="xy-vault-title">{opened ? opened.title : envelope.title}</strong>
            <div className="xy-vault-meta">
              <span className="xy-vault-alg">SM2 · SM4-CTR-SM3</span>
              <span className="xy-vault-fp">钥匙指纹 {fpLabel}</span>
              {envelope.recipients.length > 1 && (
                <span>{envelope.recipients.length} 把授权公钥</span>
              )}
            </div>
          </div>
        </div>
        <div className="xy-vault-actions">
          {opened ? (
            <>
              <button
                type="button"
                className="xy-vault-btn"
                onClick={() => setLocallyLocked(true)}
              >
                收起上锁
              </button>
              {onUnwrap && (
                <button
                  type="button"
                  className="xy-vault-btn"
                  title="将此密码卡解密并还原为普通 Markdown 明文段落"
                  onClick={() => {
                    if (window.confirm(`确定将「${opened!.title}」拆回普通明文段落吗？拆回后将不再受该密码卡保护。`)) {
                      onUnwrap(vaultSecretToMarkdown(opened!));
                    }
                  }}
                >
                  拆回明文
                </button>
              )}
              <button
                type="button"
                className="xy-vault-btn is-subtle"
                onClick={() => setUnlockedKeySession(null)}
              >
                锁定全部私钥
              </button>
            </>
          ) : keyMismatch ? (
            <button
              type="button"
              className="xy-vault-btn is-primary"
              onClick={() => setUnlockMode("import")}
            >
              切换 / 导入匹配私钥
            </button>
          ) : locallyLocked && keySession ? (
            <button
              type="button"
              className="xy-vault-btn is-primary"
              onClick={() => setLocallyLocked(false)}
            >
              一键解锁查看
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
                私钥解锁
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
      </header>

      {!opened && (
        <div className="xy-vault-locked-body">
          <p className="xy-vault-hint">
            {keyMismatch
              ? `当前内存中的私钥 (${keySession?.fingerprint.slice(0, 8)}) 与此组件加密公钥 (${fpLabel}) 不匹配。请导入对应的 SM2 私钥。`
              : envelope.hint || "此内容已在客户端通过国密 SM2 公钥加密封存，数据库仅存密文，必须使用对应 SM2 私钥方可在本地解开。"}
          </p>

          {unlockMode === "passphrase" && (
            <form className="xy-vault-form" onSubmit={unlockByPassphrase}>
              <input
                type="password"
                value={passphrase}
                onChange={e => setPassphrase(e.target.value)}
                placeholder="输入保护本地/云端备份 SM2 私钥的口令…"
                autoComplete="current-password"
                required
              />
              <button type="submit" className="xy-vault-btn is-primary" disabled={unlockBusy}>
                {unlockBusy ? "解开中…" : "解锁"}
              </button>
            </form>
          )}

          {unlockMode === "import" && (
            <form className="xy-vault-form is-stacked" onSubmit={unlockByImport}>
              <textarea
                rows={2}
                value={rawPrivInput}
                onChange={e => setRawPrivInput(e.target.value)}
                placeholder="粘贴 64 位 SM2 私钥 hex 或加密备份 JSON（.xingyu-key.json 内容）…"
                required
              />
              <div className="xy-vault-form-row">
                <input
                  type="password"
                  value={passphrase}
                  onChange={e => setPassphrase(e.target.value)}
                  placeholder="输入备份口令（若粘贴明文私钥，则作为新本机保护口令）"
                  required
                />
                <button type="submit" className="xy-vault-btn is-primary" disabled={unlockBusy}>
                  {unlockBusy ? "验证中…" : "导入并解锁"}
                </button>
              </div>
            </form>
          )}

          {error && <p className="xy-vault-err" role="alert">{error}</p>}
        </div>
      )}

      {opened && (
        <div className="xy-vault-open-body">
          {!opened.username && !opened.password && !opened.url && !(opened.fields?.length) && opened.notes ? (
            <div className="xy-vault-prose-wrap">
              <pre className="xy-vault-prose">{opened.notes}</pre>
              <div className="xy-vault-prose-bar">
                <button type="button" className="xy-vault-mini-btn" onClick={() => copyValue("prose", opened!.notes!)}>
                  {copiedKey === "prose" ? "已复制原文" : "复制原文"}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="xy-vault-rows">
                {opened.username && (
                  <VaultDataRow
                    label="账号 / 标识"
                    value={opened.username}
                    secret={false}
                    revealed={true}
                    copied={copiedKey === "username"}
                    onToggleReveal={() => {}}
                    onCopy={() => copyValue("username", opened!.username!)}
                  />
                )}
                {opened.password && (
                  <VaultDataRow
                    label="密码 / 密钥"
                    value={opened.password}
                    secret={true}
                    revealed={Boolean(revealed["password"])}
                    copied={copiedKey === "password"}
                    onToggleReveal={() => setRevealed(r => ({ ...r, password: !r.password }))}
                    onCopy={() => copyValue("password", opened!.password!)}
                  />
                )}
                {opened.url && (
                  <VaultDataRow
                    label="关联地址"
                    value={opened.url}
                    secret={false}
                    revealed={true}
                    copied={copiedKey === "url"}
                    onToggleReveal={() => {}}
                    onCopy={() => copyValue("url", opened!.url!)}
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
                      onCopy={() => copyValue(fk, f.value)}
                    />
                  );
                })}
              </div>
              {opened.notes && (
                <div className="xy-vault-notes">
                  <span>加密备注</span>
                  <pre>{opened.notes}</pre>
                </div>
              )}
            </>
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
        {secret && !revealed ? "•".repeat(Math.min(18, Math.max(8, value.length))) : value}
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
