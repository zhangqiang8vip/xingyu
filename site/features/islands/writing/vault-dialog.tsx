"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  createAndSaveKeyPair,
  fetchServerE2EEKeys,
  importPrivateKeyBackup,
  unlockLocalOrCloudKey,
} from "@/features/crypto/client-sync";
import { sm2Fingerprint } from "@/features/crypto/sm2";
import {
  getUnlockedKeySession,
  loadLocalWrappedKeyRing,
  sealVaultBlock,
  type RecipientPublicKey,
  type UnlockedKeyIdentity,
  type VaultField,
} from "@/features/crypto/vault";
import { Icon } from "../icons";
import { Modal } from "./common";

const COLLAB_STORAGE_KEY = "xingyu:e2ee:extra-recipients";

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
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(COLLAB_STORAGE_KEY);
      if (raw) {
        const list = JSON.parse(raw) as RecipientPublicKey[];
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item?.publicKey && !map.has(item.publicKey)) map.set(item.publicKey, item);
          }
        }
      }
    } catch {
      // ignore invalid storage
    }
  }
  return Array.from(map.values());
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
        if (passphrase.trim().length < 6) {
          throw new Error(t("保护口令至少需要 6 位", "Passphrase must be at least 6 characters"));
        }
        const created = await createAndSaveKeyPair(passphrase, label.trim() || "主私钥", syncCloud, demo);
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
        <strong style={{ fontSize: 15 }}>{title ?? t("解锁国密 SM2 私钥", "Unlock SM2 Private Key")}</strong>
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
        {mode === "create" && (
          <label className="wr-label">
            {t("密钥名称", "Key label")}
            <input className="st-field" value={label} onChange={e => setLabel(e.target.value)} required />
          </label>
        )}
        {mode === "import" && (
          <label className="wr-label">
            {t(".xingyu-key.json 或 64 位 SM2 私钥", "Backup JSON or 64-hex private key")}
            <textarea className="st-field" rows={3} value={importText} onChange={e => setImportText(e.target.value)} required />
          </label>
        )}
        <label className="wr-label">
          {mode === "unlock"
            ? t("保护口令", "Passphrase")
            : t("保护口令（至少 6 位，用于封装本机私钥）", "Passphrase (min 6 chars)")}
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
  onInsert,
  onClose,
}: {
  demo: boolean;
  t: (zh: string, en: string) => string;
  onInsert: (markdownSnippet: string) => void;
  onClose: () => void;
}) {
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const [publicTitle, setPublicTitle] = useState("");
  const [hint, setHint] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [fields, setFields] = useState<VaultField[]>([]);
  const [recipients, setRecipients] = useState<RecipientPublicKey[]>(() => loadKnownRecipients(getUnlockedKeySession()));
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => {
    const s = getUnlockedKeySession();
    return s ? [s.publicHex] : [];
  });
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    const base = loadKnownRecipients(session);
    if (demo) {
      Promise.resolve().then(() => {
        if (!alive) return;
        setRecipients(base);
        if (session && selectedKeys.length === 0) setSelectedKeys([session.publicHex]);
      });
      return () => { alive = false; };
    }
    void fetchServerE2EEKeys("tenant")
      .then(keys => {
        if (!alive) return;
        const map = new Map<string, RecipientPublicKey>();
        for (const r of base) map.set(r.publicKey, r);
        for (const k of keys) {
          if (k.status !== "revoked" && k.public_key && !map.has(k.public_key)) {
            map.set(k.public_key, {
              kid: k.kid,
              publicKey: k.public_key,
              fingerprint: k.fingerprint || sm2Fingerprint(k.public_key),
              label: k.label,
            });
          }
        }
        const merged = Array.from(map.values());
        setRecipients(merged);
        if (session) {
          setSelectedKeys(prev => prev.includes(session.publicHex) ? prev : [session.publicHex, ...prev]);
        }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [demo, session, selectedKeys.length]);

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

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErr("");
    const activeRecipients = recipients.filter(r => selectedKeys.includes(r.publicKey));
    if (activeRecipients.length === 0) {
      setErr(t("请至少选择一位加密接收方公钥。", "Select at least one recipient public key."));
      return;
    }
    const title = publicTitle.trim() || t("加密凭据", "Encrypted Credential");
    const cleanFields = fields
      .map(f => ({ ...f, label: f.label.trim(), value: f.value }))
      .filter(f => f.label && f.value);
    const envelope = sealVaultBlock(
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
  }

  return (
    <Modal title={t("插入国密密码组件 (SM2 + SM4-CTR-SM3)", "Insert SM2 Vault Card")} t={t} busy={false} close={onClose}>
      {!session && recipients.length === 0 ? (
        <KeyUnlockBox
          demo={demo}
          t={t}
          title={t("尚未配置 SM2 公私钥", "Set up SM2 KeyPair first")}
          subtitle={t("生成或解锁您的 SM2 密钥后，即可在文章内嵌入零知识密码卡片。", "Generate or unlock an SM2 keypair to seal credential cards.")}
          onUnlocked={id => {
            setSession(id);
            setSelectedKeys([id.publicHex]);
          }}
          onCancel={onClose}
        />
      ) : (
        <form onSubmit={handleSubmit} style={{ display: "grid", gap: 10 }}>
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
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t("允许解开此密码卡的 SM2 接收方", "Allowed SM2 recipients")}</span>
            {recipients.map(r => (
              <label key={r.publicKey} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={selectedKeys.includes(r.publicKey)}
                  onChange={() => toggleRecipient(r.publicKey)}
                />
                <span>{r.label || r.kid}</span>
                <code>{r.fingerprint}</code>
              </label>
            ))}
          </div>

          {err && <p className="wr-alert" role="alert">{err}</p>}
          <div className="wr-modal-foot">
            <button type="button" className="st-btn" onClick={onClose}>{t("取消", "Cancel")}</button>
            <button type="submit" className="st-btn st-primary">
              🔐 {t("客户端加密并插入文章", "Encrypt & Insert Vault")}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
