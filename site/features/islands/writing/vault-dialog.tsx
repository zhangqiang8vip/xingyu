"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  createAndSaveKeyPair,
  fetchServerE2EEKeys,
  fetchTenantRecipientKeys,
  importPrivateKeyBackup,
  loadKnownRecipients,
  unlockKeySessionQuick,
  unlockLocalOrCloudKey,
} from "@/features/crypto/client-sync";
import {
  E2EE_SUITE,
  RSA_SUITE_ID,
  detectSuiteFromPublicKey,
  getUnlockedKeySession,
  isPinLockedPayload,
  isSupportedSuite,
  keySuiteOf,
  loadLocalWrappedKeyRing,
  openVaultBlockAsync,
  parseInlineVaultToken,
  parseVaultBlock,
  registerPinLease,
  sealInlineVaultTokenAsync,
  sealInlineVaultTokenWithPinAsync,
  sealVaultBlockAsync,
  sealVaultBlockWithPinAsync,
  setUnlockedKeySession,
  tryOpenVaultEnvelopeWithLeasesAsync,
  unlockPinLockedPayloadAsync,
  vaultSecretToMarkdown,
  type E2eeSuite,
  type RecipientPublicKey,
  type UnlockedKeyIdentity,
  type VaultBlockEnvelope,
  type VaultField,
  type VaultSecretPayload,
} from "@/features/crypto/vault";
import { Icon } from "../icons";
import { Modal } from "./common";

export { loadKnownRecipients };

function suiteShortLabel(suite: string | undefined, t: (zh: string, en: string) => string): string {
  return suite === RSA_SUITE_ID
    ? t("RSA-OAEP · 国际", "RSA-OAEP · Intl")
    : t("SM2 · 国密", "SM2 · Guomi");
}

function recipientSuiteOf(r: Pick<RecipientPublicKey, "suite" | "publicKey">): E2eeSuite | null {
  const detected = detectSuiteFromPublicKey(r.publicKey);
  if (!detected) return null;
  if (r.suite && isSupportedSuite(r.suite) && r.suite !== detected) return null;
  return detected;
}

function generateStrongPassword(len = 20): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => chars[b % chars.length]!).join("");
}

export function KeyUnlockBox({
  demo,
  t,
  title,
  subtitle,
  onUnlocked,
  onCancel,
}: {
  demo: boolean;
  t: (zh: string, en: string) => string;
  title?: string;
  subtitle?: string;
  onUnlocked: (id: UnlockedKeyIdentity) => void;
  onCancel?: () => void;
}) {
  const [hasLocal, setHasLocal] = useState<boolean | null>(null);
  const [mode, setMode] = useState<"unlock" | "create" | "import">("unlock");
  const [passphrase, setPassphrase] = useState("");
  const [genSuite, setGenSuite] = useState<E2eeSuite>(E2EE_SUITE);
  const [label, setLabel] = useState(() => t("主设备 SM2 私钥", "Primary SM2 Key"));
  const [importText, setImportText] = useState("");
  const [syncCloud, setSyncCloud] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    void (async () => {
      const ring = await loadLocalWrappedKeyRing().catch(() => null);
      if (!alive) return;
      if (ring) {
        setHasLocal(true);
        setMode("unlock");
        return;
      }
      if (!demo) {
        const keys = await fetchServerE2EEKeys("self").catch(() => []);
        if (!alive) return;
        const hasCloudBackup = keys.some(k => Boolean(k.encrypted_backup));
        setHasLocal(hasCloudBackup);
        if (!hasCloudBackup) setMode("create");
      } else {
        setHasLocal(false);
        setMode("create");
      }
    })();
    return () => { alive = false; };
  }, [demo]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      let id: UnlockedKeyIdentity;
      if (mode === "unlock") {
        id = await unlockLocalOrCloudKey(passphrase, demo);
      } else if (mode === "create") {
        if (passphrase.trim().length < 8) {
          throw new Error(t("保护口令至少需要 8 位（建议 12 位以上）", "Passphrase must be at least 8 characters"));
        }
        if (hasLocal === true && !window.confirm(t(
          "检测到已有 SM2 密钥，确定新建并覆盖本机默认密钥？旧密文将无法用新密钥解开。",
          "Existing SM2 key found. Overwrite local key with a new one?",
        ))) {
          return;
        }
        const fallbackLabel = genSuite === RSA_SUITE_ID ? "Primary RSA Key" : "主私钥";
        const created = await createAndSaveKeyPair(passphrase, label.trim() || fallbackLabel, syncCloud, demo, genSuite);
        id = created.unlocked;
      } else {
        id = await importPrivateKeyBackup(importText, passphrase, syncCloud, demo);
      }
      onUnlocked(id);
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div>
        <strong style={{ fontSize: 15 }}>{title ?? t("解锁 E2EE 私钥", "Unlock E2EE Private Key")}</strong>
        <p className="st-muted" style={{ marginTop: 4 }}>
          {subtitle ?? t("仅在浏览器内存解开，不发送明文私钥到服务器。", "Unlocked in browser RAM only; raw private key stays client-side.")}
        </p>
      </div>
      <div className="wr-modes" role="tablist" style={{ display: "inline-flex", width: "fit-content" }}>
        {hasLocal !== false && (
          <button type="button" aria-pressed={mode === "unlock"} onClick={() => setMode("unlock")}>
            {t("口令解锁", "Unlock")}
          </button>
        )}
        <button type="button" aria-pressed={mode === "create"} onClick={() => setMode("create")}>
          {t("新建密钥对", "New KeyPair")}
        </button>
        <button type="button" aria-pressed={mode === "import"} onClick={() => setMode("import")}>
          {t("导入备份", "Import")}
        </button>
      </div>

      <form onSubmit={e => void submit(e)} style={{ display: "grid", gap: 10 }}>
        {mode === "create" && hasLocal === true && (
          <p className="wr-alert" style={{ margin: 0, fontSize: 12.5 }}>
            {t(
              "⚠️ 检测到您已有 SM2 密钥！新建会覆盖本机默认密钥，旧密文将无法用新密钥解开。想保留旧数据请先「口令解锁」，或到「设置 → 安全密钥」做轮换。",
              "⚠️ Existing SM2 key detected. Creating a new key overwrites the local default key and cannot decrypt old data.",
            )}
          </p>
        )}
        {mode === "create" && (
          <div style={{ display: "grid", gap: 8 }}>
            <div className="wr-modes" role="tablist" style={{ display: "inline-flex", width: "fit-content" }}>
              <button
                type="button"
                aria-pressed={genSuite === E2EE_SUITE}
                onClick={() => {
                  setGenSuite(E2EE_SUITE);
                  if (label === t("主设备 RSA 私钥", "Primary RSA Key")) {
                    setLabel(t("主设备 SM2 私钥", "Primary SM2 Key"));
                  }
                }}
              >
                {t("SM2 · 国密", "SM2 · Guomi")}
              </button>
              <button
                type="button"
                aria-pressed={genSuite === RSA_SUITE_ID}
                onClick={() => {
                  setGenSuite(RSA_SUITE_ID);
                  if (label === t("主设备 SM2 私钥", "Primary SM2 Key")) {
                    setLabel(t("主设备 RSA 私钥", "Primary RSA Key"));
                  }
                }}
              >
                {t("RSA-OAEP · 国际", "RSA-OAEP · Intl")}
              </button>
            </div>
            <label className="wr-label">
              {t("密钥名称", "Key label")}
              <input className="st-field" value={label} onChange={e => setLabel(e.target.value)} required />
            </label>
          </div>
        )}
        {mode === "import" && (
          <label className="wr-label">
            {t(".xingyu-key.json、64 位 SM2 私钥或 RSA PEM 私钥", "Backup JSON, 64-hex SM2 key, or RSA PEM key")}
            <textarea className="st-field" rows={3} value={importText} onChange={e => setImportText(e.target.value)} required />
          </label>
        )}
        <label className="wr-label">
          {mode === "unlock"
            ? t("保护口令", "Passphrase")
            : t("保护口令（至少 8 位，建议 12 位以上）", "Passphrase (min 8 chars)")}
          <input
            className="st-field"
            type="password"
            value={passphrase}
            onChange={e => setPassphrase(e.target.value)}
            required
          />
        </label>
        {mode !== "unlock" && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            <input type="checkbox" checked={syncCloud} onChange={e => setSyncCloud(e.target.checked)} />
            {t("将口令加密备份同步至服务器（支持换设备恢复）", "Sync passphrase-wrapped backup to server")}
          </label>
        )}
        {err && <p className="wr-alert" role="alert">{err}</p>}
        <div className="wr-modal-foot">
          {onCancel && (
            <button type="button" className="st-btn" onClick={onCancel}>{t("取消", "Cancel")}</button>
          )}
          <button type="submit" className="st-btn st-primary" disabled={busy}>
            {busy ? t("处理中…", "Working…") : mode === "unlock" ? t("解锁", "Unlock") : mode === "create" ? t("生成并解锁", "Generate & Unlock") : t("导入并解锁", "Import & Unlock")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function VaultSealDialog({
  demo,
  t,
  initialNotes,
  initialTitle,
  onInsert,
  onClose,
}: {
  demo: boolean;
  t: (zh: string, en: string) => string;
  initialNotes?: string;
  initialTitle?: string;
  onInsert: (markdownSnippet: string) => void;
  onClose: () => void;
}) {
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const [publicTitle, setPublicTitle] = useState(() => initialTitle ?? (initialNotes ? t("私密选区片段", "Sealed Selection") : ""));
  const [hint, setHint] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState(() => initialNotes ?? "");
  const [fields, setFields] = useState<VaultField[]>([]);
  const [recipients, setRecipients] = useState<RecipientPublicKey[]>(() => loadKnownRecipients(getUnlockedKeySession()));
  const [tenantPubSet, setTenantPubSet] = useState<ReadonlySet<string>>(() => new Set());
  const [tenantErr, setTenantErr] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => {
    const s = getUnlockedKeySession();
    return s ? [s.publicHex] : [];
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    const base = loadKnownRecipients(session);
    if (demo) {
      Promise.resolve().then(() => {
        if (!alive) return;
        setRecipients(base);
        setTenantPubSet(new Set());
        setTenantErr("");
        if (session) {
          setSelectedKeys(prev => (prev.length === 0 ? [session.publicHex] : prev));
        }
      });
      return () => { alive = false; };
    }
    void fetchTenantRecipientKeys(false)
      .then(keys => {
        if (!alive) return;
        const map = new Map<string, RecipientPublicKey>();
        for (const r of base) map.set(r.publicKey, r);
        const teamSet = new Set<string>();
        for (const k of keys) {
          teamSet.add(k.publicKey);
          if (!map.has(k.publicKey)) map.set(k.publicKey, k);
        }
        setTenantPubSet(teamSet);
        setTenantErr("");
        setRecipients(Array.from(map.values()));
        if (session) {
          setSelectedKeys(prev => (prev.length === 0 ? [session.publicHex] : prev));
        }
      })
      .catch(e => {
        if (!alive) return;
        setRecipients(base);
        setTenantErr(e instanceof Error ? e.message : String(e));
      });
    return () => { alive = false; };
  }, [demo, session]);

  const activeRecipients = recipients.filter(r => selectedKeys.includes(r.publicKey));
  const selectedSuites = Array.from(
    new Set(activeRecipients.map(r => recipientSuiteOf(r)).filter((s): s is E2eeSuite => Boolean(s))),
  );
  const hasMixedSuites = selectedSuites.length > 1;

  function toggleRecipient(pubHex: string) {
    setSelectedKeys(prev => prev.includes(pubHex) ? prev.filter(p => p !== pubHex) : [...prev, pubHex]);
  }

  function addField() {
    setFields(prev => [...prev, { label: "", value: "", secret: true }]);
  }

  function updateField(idx: number, patch: Partial<VaultField>) {
    setFields(prev => prev.map((f, i) => i === idx ? { ...f, ...patch } : f));
  }

  function removeField(idx: number) {
    setFields(prev => prev.filter((_, i) => i !== idx));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErr("");
    if (activeRecipients.length === 0) {
      setErr(t("请至少选择一位加密接收方公钥。", "Select at least one recipient public key."));
      return;
    }
    if (activeRecipients.some(r => !recipientSuiteOf(r))) {
      setErr(t("存在无效或算法不匹配的接收方公钥。", "One or more selected recipient keys are invalid."));
      return;
    }
    if (hasMixedSuites) {
      setErr(t("同一密码卡不能混选 SM2 与 RSA-OAEP 接收方，请只保留一种算法。", "Cannot mix SM2 and RSA-OAEP recipients in one vault card."));
      return;
    }
    const title = publicTitle.trim() || t("加密凭据", "Encrypted Credential");
    const cleanFields = fields
      .map(f => ({ ...f, label: f.label.trim(), value: f.value }))
      .filter(f => f.label && f.value);
    setBusy(true);
    try {
      const envelope = await sealVaultBlockAsync(
        {
          title,
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password ? { password } : {}),
          ...(url.trim() ? { url: url.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(cleanFields.length ? { fields: cleanFields } : {}),
        },
        activeRecipients,
        { publicTitle: title, hint },
      );
      const snippet = "```xingyu-vault\n" + JSON.stringify(envelope, null, 2) + "\n```";
      onInsert(snippet);
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={initialNotes ? t("选区即时加密为国密密码卡", "Seal Selection into Vault Card") : t("插入加密密码组件 (SM2 / RSA-OAEP)", "Insert Vault Card (SM2 / RSA-OAEP)")}
      t={t}
      busy={busy}
      close={onClose}
    >
      {!session && recipients.length === 0 ? (
        <KeyUnlockBox
          demo={demo}
          t={t}
          title={t("尚未配置加密公私钥", "Set up KeyPair first")}
          subtitle={t("生成或解锁您的 SM2 / RSA 密钥后，即可在文章内嵌入零知识密码卡片。", "Generate or unlock an SM2/RSA keypair to seal credential cards.")}
          onUnlocked={id => {
            setSession(id);
            setSelectedKeys([id.publicHex]);
          }}
          onCancel={onClose}
        />
      ) : (
        <form onSubmit={e => void handleSubmit(e)} style={{ display: "grid", gap: 10 }}>
          {!session && (
            <div className="wr-alert" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span>{t("当前使用公钥离线加密（生成后需私钥解锁才可查看明文）。", "Encrypting with public key only; private key needed to open.")}</span>
            </div>
          )}
          <label className="wr-label">
            {t("卡片公开标题（未解锁时也显示，请勿填写敏感密码）", "Public card label (visible while locked)")}
            <input
              className="st-field"
              required
              value={publicTitle}
              onChange={e => setPublicTitle(e.target.value)}
              placeholder={t("例如：生产库主账号 / Cloudflare API Token", "e.g. Production DB Root / API Key")}
            />
          </label>
          <label className="wr-label">
            {t("可见提示（可选）", "Optional hint (visible while locked)")}
            <input className="st-field" value={hint} onChange={e => setHint(e.target.value)} placeholder={t("例如：仅运维负责人持私钥解开", "Ops team private key only")} />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label className="wr-label">
              {t("账号 / 用户名（加密）", "Username (encrypted)")}
              <input className="st-field" value={username} onChange={e => setUsername(e.target.value)} />
            </label>
            <label className="wr-label">
              {t("访问地址 / URL（加密）", "URL (encrypted)")}
              <input className="st-field" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." />
            </label>
          </div>
          <label className="wr-label">
            {t("密码 / Secret / Token（加密）", "Password / Secret (encrypted)")}
            <div style={{ display: "flex", gap: 6 }}>
              <input className="st-field" value={password} onChange={e => setPassword(e.target.value)} style={{ flex: 1, fontFamily: "var(--font-mono, monospace)" }} />
              <button type="button" className="st-btn" onClick={() => setPassword(generateStrongPassword(20))}>
                {t("随机强密", "Random")}
              </button>
            </div>
          </label>

          {fields.map((f, idx) => (
            <div key={idx} style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr auto auto", gap: 6, alignItems: "center" }}>
              <input
                className="st-field"
                value={f.label}
                onChange={e => updateField(idx, { label: e.target.value })}
                placeholder={t("字段名 (如 TOTP)", "Field name")}
              />
              <input
                className="st-field"
                value={f.value}
                onChange={e => updateField(idx, { value: e.target.value })}
                placeholder={t("敏感值（加密）", "Value (encrypted)")}
              />
              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                <input type="checkbox" checked={f.secret !== false} onChange={e => updateField(idx, { secret: e.target.checked })} />
                {t("隐匿", "Mask")}
              </label>
              <button type="button" className="st-btn" onClick={() => removeField(idx)} aria-label="Remove">
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}

          <div>
            <button type="button" className="st-btn" onClick={addField}>
              <Icon name="plus" size={14} />{t("新增自定义加密字段", "Add encrypted field")}
            </button>
          </div>

          <label className="wr-label">
            {t("附加私密备注（加密）", "Private notes (encrypted)")}
            <textarea className="st-field" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
          </label>

          <div style={{ display: "grid", gap: 4 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t("允许解开此密码卡的接收方（单卡需同一种算法）", "Allowed recipients (single suite per card)")}</span>
            {recipients.map(r => (
              <label key={r.publicKey} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={selectedKeys.includes(r.publicKey)}
                  onChange={() => toggleRecipient(r.publicKey)}
                />
                <span>{r.label || r.kid}</span>
                {tenantPubSet.has(r.publicKey) && r.publicKey !== session?.publicHex && (
                  <span className="wr-ver-pill" style={{ fontSize: 11, padding: "1px 6px" }}>
                    {t("团队", "Team")}
                  </span>
                )}
                <span className="wr-ver-pill" style={{ fontSize: 11, padding: "1px 6px" }}>
                  {suiteShortLabel(recipientSuiteOf(r) ?? r.suite, t)}
                </span>
                <code>{r.fingerprint}</code>
              </label>
            ))}
            {tenantErr && (
              <span style={{ fontSize: 12, color: "#c93b3b" }} role="alert">
                {t("团队公钥加载失败，仅显示本机已保存接收方：", "Could not load tenant keys: ")}{tenantErr}
              </span>
            )}
            {hasMixedSuites && (
              <span style={{ fontSize: 12, color: "#c93b3b" }}>
                {t("同一密码卡不能混选 SM2 与 RSA-OAEP 接收方，请取消其中一种算法。", "Cannot mix SM2 and RSA-OAEP recipients in one vault card.")}
              </span>
            )}
          </div>

          {err && <p className="wr-alert" role="alert">{err}</p>}
          <div className="wr-modal-foot">
            <button type="button" className="st-btn" onClick={onClose}>{t("取消", "Cancel")}</button>
            <button type="submit" className="st-btn st-primary" disabled={busy || hasMixedSuites}>
              🔐 {busy ? t("加密中…", "Encrypting…") : (initialNotes ? t("客户端加密并替换选区", "Encrypt & Replace Selection") : t("客户端加密并插入文章", "Encrypt & Insert Vault"))}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export type CipherSnapshot = {
  isE2EE: boolean;
  maskTitle: string;
  vaultCount: number;
  envelopeJson?: string;
  redactedLines: string[];
};

export function CipherPreviewPanel({
  snapshot,
  t,
  onExit,
}: {
  snapshot: CipherSnapshot;
  t: (zh: string, en: string) => string;
  onExit: () => void;
}) {
  const [showRawJson, setShowRawJson] = useState(snapshot.isE2EE && Boolean(snapshot.envelopeJson));

  return (
    <div style={{ padding: "22px 26px", display: "grid", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "12px 16px", borderRadius: 12, border: "1px solid rgba(17, 104, 220, 0.24)", background: "rgba(17, 104, 220, 0.05)" }}>
        <div style={{ display: "grid", gap: 3 }}>
          <strong style={{ fontSize: 14 }}>
            🕶️ {t("实时密文透视 / 防肩窥护盾", "Live Ciphertext & Anti-Shoulder-Surfing Preview")}
          </strong>
          <span className="st-muted" style={{ fontSize: 12.5 }}>
            {snapshot.isE2EE
              ? t("纯本地瞬时预览：右侧展示当前若落库，数据库管理员与未持私钥者实际看到的全部内容（正文、真实标题、标签全密文）。", "Zero network calls. Shows what DB & unauthorized readers see when saved as E2EE.")
              : t("纯本地瞬时预览：公开文章下普通段落明文已自动打码防肩窥；文内嵌入的加密密码卡对外始终保持锁定状态。", "Anti-shoulder-surfing view: body text is locally masked while embedded Vault cards show locked metadata.")}
          </span>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {snapshot.envelopeJson && (
            <button type="button" className="st-btn" onClick={() => setShowRawJson(v => !v)}>
              {showRawJson ? t("切换脱敏骨架视图", "Show Redacted View") : t("查看真实 SM2+SM4 密文 JSON", "Inspect Raw Cipher JSON")}
            </button>
          )}
          <button type="button" className="st-btn st-primary" onClick={onExit}>
            {t("退出透视，回到明文写作 (Ctrl+Shift+P)", "Exit Cipher Preview")}
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12.5 }}>
        <span className="wr-ver-pill">
          {snapshot.isE2EE ? t("落库模式：全篇端到端加密 (E2EE)", "Storage: Full E2EE") : t("落库模式：公开可编（局部加密）", "Storage: Standard + Vaults")}
        </span>
        <span className="wr-ver-pill">
          {t("库内可见标题：", "Server Title: ")}<code>{snapshot.maskTitle}</code>
        </span>
        <span className="wr-ver-pill">
          {t(`内嵌密码卡：${snapshot.vaultCount} 个`, `Embedded Vaults: ${snapshot.vaultCount}`)}
        </span>
      </div>

      {showRawJson && snapshot.envelopeJson ? (
        <pre style={{ margin: 0, padding: 16, borderRadius: 12, border: "1px solid var(--line, #e2ded6)", background: "var(--surface-soft, #f7f6f2)", fontSize: 12, lineHeight: 1.55, overflowX: "auto", maxHeight: 520, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
          {snapshot.envelopeJson}
        </pre>
      ) : (
        <div style={{ padding: 18, borderRadius: 12, border: "1px solid var(--line, #e2ded6)", background: "var(--surface-soft, #faf8f4)", display: "grid", gap: 10 }}>
          {snapshot.redactedLines.length === 0 ? (
            <span className="st-muted">{t("（正文暂无内容）", "(Empty draft)")}</span>
          ) : (
            snapshot.redactedLines.map((line, i) => (
              <div key={i} style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 13, opacity: line.startsWith("🔐") ? 1 : 0.72, color: line.startsWith("🔐") ? "#1168dc" : "inherit", fontWeight: line.startsWith("🔐") ? 600 : 400 }}>
                {line}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function ModeSwitchDialog({
  targetMode,
  hasSavedDoc,
  hasSavedPlaintextHistory,
  t,
  onConfirm,
  onClose,
}: {
  targetMode: "private" | "public";
  hasSavedDoc: boolean;
  hasSavedPlaintextHistory: boolean;
  t: (zh: string, en: string) => string;
  onConfirm: (autoPurgeOnSave: boolean) => void;
  onClose: () => void;
}) {
  const [autoPurge, setAutoPurge] = useState(false);

  return (
    <Modal
      title={targetMode === "private" ? t("切换为私密端到端加密 (E2EE)", "Switch to Private E2EE Mode") : t("降级为公开明文可编模式", "Switch to Standard Plaintext Mode")}
      t={t}
      busy={false}
      close={onClose}
    >
      <div style={{ display: "grid", gap: 14 }}>
        {targetMode === "private" ? (
          <>
            <p className="st-muted" style={{ margin: 0, lineHeight: 1.6 }}>
              {t(
                "开启后，点击保存时正文、真实标题、导语和标签全部在客户端用当前已解锁套件（RSA-OAEP 或 SM2）加密后再上传，公开发布与服务端行级协同将自动停用。",
                "Title, summary, tags, and body will be encrypted client-side on save. Public publishing and server row-level co-editing are disabled.",
              )}
            </p>
            {hasSavedDoc && hasSavedPlaintextHistory && (
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13, padding: 12, borderRadius: 10, border: "1px solid rgba(17, 104, 220, 0.25)", background: "rgba(17, 104, 220, 0.05)" }}>
                <input type="checkbox" checked={autoPurge} onChange={e => setAutoPurge(e.target.checked)} style={{ marginTop: 3 }} />
                <span>
                  {t(
                    "加密保存完成后，自动销毁数据库中此前以明文留存的历史版本快照（推荐：防止拖库通过历史记录还原明文）。",
                    "Automatically purge old plaintext document_versions right after encrypted save succeeds (recommended).",
                  )}
                </span>
              </label>
            )}
          </>
        ) : (
          <div className="wr-alert" style={{ margin: 0, lineHeight: 1.6 }}>
            {t(
              "安全降级提醒：切换为公开明文并点击保存后，本文真实标题与正文将以明文存回服务端数据库，并恢复支持博客公开发布、多人三路合并及默认 AI/MCP 检索。如只希望隐藏账号密码，建议保持公开模式并使用「国密密码组件」。",
              "Security notice: saving in Standard mode stores plaintext title & body on the server and re-enables public publishing, collaborative merge, and default AI/MCP indexing.",
            )}
          </div>
        )}
        <div className="wr-modal-foot">
          <button type="button" className="st-btn" onClick={onClose}>{t("取消", "Cancel")}</button>
          <button type="button" className="st-btn st-primary" onClick={() => onConfirm(targetMode === "private" ? autoPurge : false)}>
            {targetMode === "private" ? t("确认切为私密加密", "Enable Private E2EE") : t("确认切换为公开明文", "Confirm Switch to Standard")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function VaultBlockEditModal({
  rawJsonSource,
  demo,
  t,
  onSaveFence,
  onUnwrapPlain,
  onClose,
}: {
  rawJsonSource: string;
  demo: boolean;
  t: (zh: string, en: string) => string;
  onSaveFence: (nextFenceMarkdown: string) => void;
  onUnwrapPlain: (plainMarkdown: string) => void;
  onClose: () => void;
}) {
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const parsedEnv: VaultBlockEnvelope | null = useMemo(() => parseVaultBlock(rawJsonSource), [rawJsonSource]);

  const attemptKey = parsedEnv && session ? `${rawJsonSource}\0${session.fingerprint}\0${session.kid}` : "";
  const [openResult, setOpenResult] = useState<{
    key: string;
    secret: VaultSecretPayload | null;
    err: string;
  }>({ key: "", secret: null, err: "" });

  const [title, setTitle] = useState(() => parsedEnv?.title ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState("");

  useEffect(() => {
    if (!attemptKey || !parsedEnv || !session) return;
    let alive = true;
    void openVaultBlockAsync(parsedEnv, session.privateHex)
      .then(sec => {
        if (!alive) return;
        setOpenResult({ key: attemptKey, secret: sec, err: "" });
        setTitle(sec.title);
        setUsername(sec.username ?? "");
        setPassword(sec.password ?? "");
        setUrl(sec.url ?? "");
        setNotes(sec.notes ?? "");
      })
      .catch(e => {
        if (!alive) return;
        setOpenResult({ key: attemptKey, secret: null, err: e instanceof Error ? e.message : String(e) });
      });
    return () => { alive = false; };
  }, [attemptKey, parsedEnv, session]);

  const opening = Boolean(attemptKey) && openResult.key !== attemptKey;
  const openedSecret = attemptKey && openResult.key === attemptKey ? openResult.secret : null;
  const openErr = attemptKey && openResult.key === attemptKey ? openResult.err : "";

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!session || !parsedEnv) return;
    setSaveErr("");
    if (keySuiteOf(session) !== parsedEnv.suite) {
      setSaveErr(t("当前私钥算法与该密码卡不匹配。", "Active private key suite does not match this vault card."));
      return;
    }
    const recipients = loadKnownRecipients(session).filter(r => recipientSuiteOf(r) === parsedEnv.suite);
    if (recipients.length === 0) {
      setSaveErr(t("未找到与该密码卡算法匹配的接收方公钥。", "No recipient public key matches this vault card suite."));
      return;
    }
    const cleanTitle = title.trim() || t("加密凭据", "Secret");
    const isProse = !username.trim() && !url.trim() && !(openedSecret?.fields?.length) && !password;
    setBusy(true);
    try {
      const nextEnv = await sealVaultBlockAsync(
        {
          title: cleanTitle,
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password ? { password } : {}),
          ...(url.trim() ? { url: url.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(openedSecret?.fields?.length ? { fields: openedSecret.fields } : {}),
        },
        recipients,
        { publicTitle: cleanTitle, mode: isProse ? "text" : "credentials" },
      );
      onSaveFence("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
    } catch (error) {
      setSaveErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t("查看 / 编辑加密密码组件", "View & Edit Encrypted Block")} t={t} busy={busy} close={onClose}>
      {!parsedEnv ? (
        <p className="wr-alert">{t("该代码块不是有效的 SM2/RSA 加密信封。", "Invalid vault JSON envelope.")}</p>
      ) : opening ? (
        <p className="st-muted" style={{ margin: 0 }}>{t("正在本地解密…", "Decrypting locally…")}</p>
      ) : !session || !openedSecret ? (
        <div style={{ display: "grid", gap: 12 }}>
          {openErr && <p className="wr-alert">{openErr}</p>}
          <KeyUnlockBox
            demo={demo}
            t={t}
            title={t(`解锁「${parsedEnv.title}」`, `Unlock "${parsedEnv.title}"`)}
            subtitle={t(`输入保护口令解开本机 ${suiteShortLabel(parsedEnv.suite, t)} 私钥后，即可查看和直接修改加密内容。`, "Unlock matching key to view and edit.")}
            onUnlocked={id => {
              setSession(id);
            }}
            onCancel={onClose}
          />
        </div>
      ) : (
        <form onSubmit={e => void handleSave(e)} style={{ display: "grid", gap: 10 }}>
          <label className="wr-label">
            {t("公开卡片名称", "Label")}
            <input className="st-field" value={title} onChange={e => setTitle(e.target.value)} required />
          </label>
          {(password || !notes || username || url) && (
            <label className="wr-label">
              {t("密码 / 密钥内容", "Password / Secret")}
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="st-field"
                  type={showSecret ? "text" : "password"}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  style={{ flex: 1, fontFamily: "var(--font-mono, monospace)" }}
                />
                <button type="button" className="st-btn" onClick={() => setShowSecret(v => !v)}>
                  {showSecret ? t("隐藏", "Hide") : t("显示", "Show")}
                </button>
              </div>
            </label>
          )}
          {(username || url) && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label className="wr-label">
                {t("账号", "Username")}
                <input className="st-field" value={username} onChange={e => setUsername(e.target.value)} />
              </label>
              <label className="wr-label">
                {t("地址", "URL")}
                <input className="st-field" value={url} onChange={e => setUrl(e.target.value)} />
              </label>
            </div>
          )}
          {(notes || !password) && (
            <label className="wr-label">
              {t("加密正文 / 备注（编辑即实时重加密）", "Encrypted Text / Notes")}
              <textarea className="st-field" rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
            </label>
          )}
          {saveErr && <p className="wr-alert" role="alert">{saveErr}</p>}
          <div className="wr-modal-foot" style={{ justifyContent: "space-between" }}>
            <button
              type="button"
              className="st-btn"
              onClick={() => {
                if (window.confirm(t(`确定将「${title || parsedEnv.title}」拆回普通明文段落吗？`, "Unwrap into plaintext Markdown?"))) {
                  onUnwrapPlain(vaultSecretToMarkdown({ ...openedSecret, title, username, password, url, notes }));
                }
              }}
            >
              {t("拆回明文段落", "Unwrap to Plaintext")}
            </button>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="st-btn" onClick={onClose}>{t("取消", "Cancel")}</button>
              <button type="submit" className="st-btn st-primary" disabled={busy}>
                🔐 {busy ? t("加密中…", "Encrypting…") : t("加密更新", "Save Encrypted")}
              </button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}

export type InlineVaultTarget = {
  rawSource: string;
  isInline: boolean;
  anchor: { left: number; top: number; bottom: number };
};

export function InlineVaultPopover({
  target,
  demo,
  t,
  onSaveMarkdown,
  onUnwrapPlain,
  onClose,
}: {
  target: InlineVaultTarget;
  demo: boolean;
  t: (zh: string, en: string) => string;
  onSaveMarkdown: (nextMarkdown: string) => void;
  onUnwrapPlain: (plainMarkdown: string) => void;
  onClose: () => void;
}) {
  const parsedEnv: VaultBlockEnvelope | null = useMemo(
    () => (target.isInline ? parseInlineVaultToken(target.rawSource) : parseVaultBlock(target.rawSource)),
    [target.isInline, target.rawSource],
  );

  const resolveKey = parsedEnv ? `${target.isInline ? "i" : "b"}\0${target.rawSource}` : "";
  const [resolvedKey, setResolvedKey] = useState("");
  const [step, setStep] = useState<"locked-sm2" | "locked-pin" | "edit">("locked-sm2");
  const [outerOpened, setOuterOpened] = useState<VaultSecretPayload | null>(null);
  const [activeIdentity, setActiveIdentity] = useState<UnlockedKeyIdentity | null>(null);
  const [activeSecret, setActiveSecret] = useState<VaultSecretPayload | null>(null);
  const [verifiedPin, setVerifiedPin] = useState("");

  const [passInput, setPassInput] = useState("");
  const [customPinInput, setCustomPinInput] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockErr, setUnlockErr] = useState("");
  const [saveBusy, setSaveBusy] = useState(false);
  const [title, setTitle] = useState(() => parsedEnv?.title ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [copied, setCopied] = useState(false);
  const [showPlain, setShowPlain] = useState(false);

  useEffect(() => {
    if (!resolveKey || !parsedEnv) return;
    let alive = true;
    void tryOpenVaultEnvelopeWithLeasesAsync(parsedEnv)
      .then(res => {
        if (!alive) return;
        setResolvedKey(resolveKey);
        setUnlockErr("");
        if (res.state === "unlocked") {
          setStep("edit");
          setOuterOpened(res.outer);
          setActiveIdentity(res.identity);
          setActiveSecret(res.secret);
          setVerifiedPin(res.pin ?? "");
          setCustomPinInput(res.pin ?? "");
          setTitle(res.secret.title ?? parsedEnv.title ?? "");
          setUsername(res.secret.username ?? "");
          setPassword(res.secret.password ?? "");
          setUrl(res.secret.url ?? "");
          setNotes(res.secret.notes ?? "");
        } else if (res.state === "locked-pin") {
          setStep("locked-pin");
          setOuterOpened(res.outer);
          setActiveIdentity(res.identity);
          setActiveSecret(null);
          setVerifiedPin("");
        } else {
          setStep("locked-sm2");
          setOuterOpened(null);
          setActiveIdentity(null);
          setActiveSecret(null);
          setVerifiedPin("");
        }
      })
      .catch(() => {
        if (!alive) return;
        setResolvedKey(resolveKey);
        setStep("locked-sm2");
        setOuterOpened(null);
        setActiveIdentity(null);
        setActiveSecret(null);
        setVerifiedPin("");
      });
    return () => { alive = false; };
  }, [resolveKey, parsedEnv]);

  const resolving = Boolean(resolveKey) && resolvedKey !== resolveKey;
  const session = activeIdentity;
  const hasPinLock = Boolean(parsedEnv?.requiresPin || isPinLockedPayload(outerOpened));
  const openErr = "";
  const activeSuiteLabel = (session ? keySuiteOf(session) : parsedEnv?.suite) === RSA_SUITE_ID ? "RSA" : "SM2";

  const isSimpleSingle = Boolean(
    target.isInline ||
    (!username && !url && !(activeSecret?.fields?.length) && !(notes && notes.includes("\n"))),
  );
  const simpleText = password || notes;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleUnlockSM2(e: FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || !parsedEnv) return;
    setUnlockBusy(true);
    setUnlockErr("");
    try {
      const id = await unlockKeySessionQuick(passInput, demo);
      const outer = await openVaultBlockAsync(parsedEnv, id.privateHex);
      setActiveIdentity(id);
      setOuterOpened(outer);
      setPassInput("");
      if (isPinLockedPayload(outer)) {
        const nextRes = await tryOpenVaultEnvelopeWithLeasesAsync(parsedEnv);
        if (nextRes.state === "unlocked") {
          onClose();
        } else {
          setStep("locked-pin");
        }
      } else {
        onClose();
      }
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : t("主私钥口令错误或私钥不匹配", "Invalid key passphrase or key"));
    } finally {
      setUnlockBusy(false);
    }
  }

  async function handleUnlockPin(e: FormEvent) {
    e.preventDefault();
    if (!passInput.trim() || !outerOpened) return;
    setUnlockBusy(true);
    setUnlockErr("");
    try {
      await unlockPinLockedPayloadAsync(outerOpened, passInput);
      registerPinLease(passInput);
      setPassInput("");
      onClose();
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : t("独立口令错误或密文已损坏", "Invalid item passphrase"));
    } finally {
      setUnlockBusy(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!parsedEnv || !session) {
      setUnlockErr(t("请先解锁对应主私钥", "Unlock private key first"));
      return;
    }
    const targetSuite = parsedEnv.suite;
    if (keySuiteOf(session) !== targetSuite) {
      setUnlockErr(t("当前解锁私钥算法与密文不匹配，请先解锁对应算法的私钥。", "Active key suite does not match this envelope."));
      return;
    }
    const recipients = loadKnownRecipients(session).filter(r => recipientSuiteOf(r) === targetSuite);
    if (recipients.length === 0) {
      setUnlockErr(t("未找到与该密文算法匹配的接收方公钥。", "No recipient public key matches this envelope suite."));
      return;
    }
    const customPin = customPinInput.trim();
    setUnlockErr("");
    setSaveBusy(true);
    try {
      if (target.isInline) {
        const plain = simpleText.trim();
        if (!plain) {
          onUnwrapPlain("");
          return;
        }
        if (customPin) {
          const { markdown } = await sealInlineVaultTokenWithPinAsync(plain, recipients, customPin, t("私密字段", "Secret"));
          registerPinLease(customPin);
          onSaveMarkdown(markdown);
          return;
        }
        const { markdown } = await sealInlineVaultTokenAsync(plain, recipients, t("私密字段", "Secret"));
        onSaveMarkdown(markdown);
        return;
      }
      const cleanTitle = title.trim() || parsedEnv.title || t("加密凭据", "Secret");
      const isProse = !username.trim() && !url.trim() && !(activeSecret?.fields?.length) && !password;
      const cleanPayload: VaultSecretPayload = {
        title: cleanTitle,
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
        ...(url.trim() ? { url: url.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(activeSecret?.fields?.length ? { fields: activeSecret.fields } : {}),
      };
      if (customPin) {
        const nextEnv = await sealVaultBlockWithPinAsync(cleanPayload, recipients, customPin, {
          publicTitle: cleanTitle,
          mode: isProse ? "text" : "credentials",
        });
        registerPinLease(customPin);
        onSaveMarkdown("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
        return;
      }
      const nextEnv = await sealVaultBlockAsync(cleanPayload, recipients, {
        publicTitle: cleanTitle,
        mode: isProse ? "text" : "credentials",
      });
      onSaveMarkdown("```xingyu-vault\n" + JSON.stringify(nextEnv, null, 2) + "\n```");
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSaveBusy(false);
    }
  }

  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(12, Math.min(target.anchor.left, vw - 376));
  const top = Math.max(12, Math.min(target.anchor.bottom + 8, vh - 260));

  return (
    <>
      <div className="wr-ipop-backdrop" onMouseDown={onClose} />
      <div
        className="wr-ipop"
        role="dialog"
        aria-label={t("私密字段", "Secret")}
        style={{ left: `${left}px`, top: `${top}px` }}
        onMouseDown={e => e.stopPropagation()}
      >
        {!parsedEnv ? (
          <p className="wr-alert" style={{ margin: 0 }}>{t("无效密文令牌（或为已禁用的无主私钥旧格式）", "Invalid secret token")}</p>
        ) : resolving ? (
          <span style={{ fontSize: 12, color: "var(--faint)" }}>{t("正在验证授权…", "Checking lease…")}</span>
        ) : step === "locked-sm2" ? (
          <form onSubmit={e => void handleUnlockSM2(e)} style={{ display: "grid", gap: 6 }}>
            <div className="wr-ipop-row">
              <input
                type="password"
                className="wr-ipop-input"
                placeholder={activeSuiteLabel === "RSA"
                  ? t("输入 RSA 主私钥口令或 PEM 私钥…", "RSA passphrase or PEM key…")
                  : t("输入 SM2 主私钥口令或 64 位私钥…", "SM2 passphrase or 64-hex key…")}
                value={passInput}
                onChange={e => setPassInput(e.target.value)}
                autoFocus
              />
              <button type="submit" className="st-btn st-primary" disabled={unlockBusy}>
                {unlockBusy ? "…" : t("解锁", "Unlock")}
              </button>
            </div>
            <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
              {parsedEnv.requiresPin
                ? t(`第 1/2 步：解锁 ${activeSuiteLabel} 主私钥（授权 5 分钟，自动解锁同密钥区块）`, `Step 1/2: Unlock ${activeSuiteLabel} private key (5-min lease)`)
                : t("验证后原地显示原文（授权 5 分钟，跨文章生效）", "Unlocks in-place for 5 minutes across articles")}
            </span>
            {(unlockErr || openErr) && (
              <span style={{ fontSize: 12, color: "#c93b3b" }}>{unlockErr || openErr}</span>
            )}
          </form>
        ) : step === "locked-pin" ? (
          <form onSubmit={e => void handleUnlockPin(e)} style={{ display: "grid", gap: 6 }}>
            <div className="wr-ipop-row">
              <input
                type="password"
                className="wr-ipop-input"
                placeholder={t("输入此密文的专属口令，回车查看…", "Passphrase for this secret…")}
                value={passInput}
                onChange={e => setPassInput(e.target.value)}
                autoFocus
              />
              <button type="submit" className="st-btn st-primary" disabled={unlockBusy}>
                {unlockBusy ? "…" : t("确认", "OK")}
              </button>
            </div>
            <span style={{ fontSize: 11.5, color: "var(--faint)" }}>
              {t("第 2/2 步：验证后原地显示原文（该口令独立授权 5 分钟）", "Step 2/2: Enter item passphrase (5-min lease)")}
            </span>
            {unlockErr && <span style={{ fontSize: 12, color: "#c93b3b" }}>{unlockErr}</span>}
          </form>
        ) : !activeSecret ? null : (
          <form onSubmit={e => void handleSave(e)} style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 11.5, color: "var(--faint)" }}>
              <span>
                {hasPinLock
                  ? t(`🔑 ${activeSuiteLabel} (${session?.fingerprint.slice(0, 8)}) + 独立口令双层授权中`, `🔑 ${activeSuiteLabel} + PIN active`)
                  : t(`🔓 ${activeSuiteLabel} (${session?.fingerprint.slice(0, 8)}) 临时授权中（5 分钟自动恢复）`, `🔓 ${activeSuiteLabel} active (5-min auto-lock)`)}
              </span>
              {session && (
                <button
                  type="button"
                  className="st-btn"
                  style={{ padding: "1px 7px", fontSize: 11 }}
                  onClick={() => { setUnlockedKeySession(null); onClose(); }}
                >
                  🔒 {t("锁上", "Lock")}
                </button>
              )}
            </div>
            {isSimpleSingle ? (
              <div className="wr-ipop-row">
                <input
                  type={showPlain ? "text" : "password"}
                  className="wr-ipop-input"
                  style={{ fontFamily: "var(--font-mono, monospace)" }}
                  value={simpleText}
                  onChange={e => {
                    const v = e.target.value;
                    if (password && !notes) setPassword(v);
                    else setNotes(v);
                  }}
                  autoFocus
                />
                <button type="button" className="st-btn" onClick={() => setShowPlain(v => !v)}>
                  {showPlain ? t("隐藏", "Hide") : t("显示", "Show")}
                </button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  className="wr-ipop-input"
                  placeholder={t("标签名称", "Label")}
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                />
                {username !== "" && (
                  <input
                    type="text"
                    className="wr-ipop-input"
                    placeholder={t("账号", "Username")}
                    value={username}
                    onChange={e => setUsername(e.target.value)}
                  />
                )}
                {password !== "" && (
                  <div className="wr-ipop-row">
                    <input
                      type={showPlain ? "text" : "password"}
                      className="wr-ipop-input"
                      style={{ fontFamily: "var(--font-mono, monospace)" }}
                      placeholder={t("密码 / 密钥", "Secret")}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                    />
                    <button type="button" className="st-btn" onClick={() => setShowPlain(v => !v)}>
                      {showPlain ? t("隐藏", "Hide") : t("显示", "Show")}
                    </button>
                  </div>
                )}
                {(notes !== "" || !password) && (
                  <textarea
                    rows={3}
                    className="wr-ipop-textarea"
                    placeholder={t("加密正文 / 备注", "Encrypted notes")}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                  />
                )}
              </>
            )}
            <input
              type="password"
              className="wr-ipop-input"
              style={{ fontSize: 12 }}
              placeholder={verifiedPin
                ? t(`独立口令（留空则仅用 ${activeSuiteLabel} 主私钥）`, `PIN (clear to use ${activeSuiteLabel} only)`)
                : t(`附加独立口令（可选；外层始终由 ${activeSuiteLabel} 锁住）`, `Optional inner passphrase (${activeSuiteLabel} still required)`)}
              value={customPinInput}
              onChange={e => setCustomPinInput(e.target.value)}
            />
            {unlockErr && <span style={{ fontSize: 12, color: "#c93b3b" }}>{unlockErr}</span>}
            <div className="wr-ipop-actions">
              <div className="wr-ipop-btns">
                <button
                  type="button"
                  className="st-btn"
                  onClick={() => {
                    const textToCopy = isSimpleSingle ? simpleText : (password || notes || username);
                    if (!textToCopy) return;
                    void navigator.clipboard?.writeText(textToCopy);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  }}
                >
                  {copied ? t("已复制", "Copied") : t("复制", "Copy")}
                </button>
                <button
                  type="button"
                  className="st-btn"
                  onClick={() => {
                    const plain = target.isInline
                      ? simpleText
                      : vaultSecretToMarkdown({ ...activeSecret!, title, username, password, url, notes });
                    onUnwrapPlain(plain);
                  }}
                >
                  {t("变回明文", "To Plaintext")}
                </button>
              </div>
              <div className="wr-ipop-btns">
                <button type="button" className="st-btn" onClick={onClose}>{t("关闭", "Close")}</button>
                <button type="submit" className="st-btn st-primary" disabled={saveBusy}>
                  {saveBusy ? "…" : t("保存", "Save")}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </>
  );
}
