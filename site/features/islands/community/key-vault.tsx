"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  clearLocalKeyAndLock,
  createAndSaveKeyPair,
  disableMCPUnlock,
  enableMCPUnlock,
  fetchMCPUnlockStatus,
  fetchServerE2EEKeys,
  importPrivateKeyBackup,
  registerServerE2EEKey,
  revokeServerE2EEKey,
  rotateAllKeysAndDocuments,
  unlockLocalOrCloudKey,
  type MCPUnlockStatus,
  type ServerE2EEKey,
} from "@/features/crypto/client-sync";
import { sm2Fingerprint, sm2ValidatePublic } from "@/features/crypto/sm2";
import {
  getUnlockedKeySession,
  loadLocalWrappedKeyRing,
  setUnlockedKeySession,
  subscribeKeySession,
  type RecipientPublicKey,
  type UnlockedKeyIdentity,
  type WrappedLocalKeyRing,
} from "@/features/crypto/vault";
import { studioUrl } from "../studio-kit";
import { Copy } from "../tools/shared";
import { Label, Line, useAction, type SectionProps } from "./shared";

const COLLAB_STORAGE_KEY = "xingyu:e2ee:extra-recipients";

function readExtraRecipients(): RecipientPublicKey[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(COLLAB_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecipientPublicKey[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeExtraRecipients(list: RecipientPublicKey[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(COLLAB_STORAGE_KEY, JSON.stringify(list));
}

export function SecurityKeys({ demo, locale }: SectionProps) {
  const { t } = locale;
  const action = useAction(locale);
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const [localRing, setLocalRing] = useState<WrappedLocalKeyRing | null>(null);
  const [serverKeys, setServerKeys] = useState<ServerE2EEKey[]>([]);
  const [mcpStatus, setMcpStatus] = useState<MCPUnlockStatus>({ unlocked: false });
  const [extraRecipients, setExtraRecipients] = useState<RecipientPublicKey[]>(() => readExtraRecipients());

  const [genPassphrase, setGenPassphrase] = useState("");
  const [genLabel, setGenLabel] = useState(() => t("主设备 SM2 私钥", "Primary SM2 Key"));
  const [genSyncCloud, setGenSyncCloud] = useState(true);

  const [unlockPass, setUnlockPass] = useState("");
  const [importText, setImportText] = useState("");
  const [importPass, setImportPass] = useState("");

  const [collabLabel, setCollabLabel] = useState("");
  const [collabPubHex, setCollabPubHex] = useState("");

  const [rotPass, setRotPass] = useState("");
  const [rotLabel, setRotLabel] = useState("");
  const [rotSyncCloud, setRotSyncCloud] = useState(true);
  const [rotPurgeHistory, setRotPurgeHistory] = useState(true);
  const [rotRevokeOld, setRotRevokeOld] = useState(true);
  const [mcpTtl, setMcpTtl] = useState<15 | 30 | 60>(15);
  const [showPrivateHex, setShowPrivateHex] = useState(false);

  const refreshState = useCallback(async () => {
    const ring = await loadLocalWrappedKeyRing().catch(() => null);
    setLocalRing(ring);
    if (!demo) {
      const [keys, mcp] = await Promise.all([
        fetchServerE2EEKeys("self").catch(() => []),
        fetchMCPUnlockStatus().catch(() => ({ unlocked: false })),
      ]);
      setServerKeys(keys);
      setMcpStatus(mcp);
    }
  }, [demo]);

  useEffect(() => {
    const unsub = subscribeKeySession(() => setSession(getUnlockedKeySession()));
    let active = true;
    void loadLocalWrappedKeyRing()
      .catch(() => null)
      .then(ring => { if (active) setLocalRing(ring); });
    if (!demo) {
      void Promise.all([
        fetchServerE2EEKeys("self").catch(() => []),
        fetchMCPUnlockStatus().catch(() => ({ unlocked: false })),
      ]).then(([keys, mcp]) => {
        if (!active) return;
        setServerKeys(keys);
        setMcpStatus(mcp);
      });
    }
    return () => {
      active = false;
      unsub();
    };
  }, [demo]);

  function handleGenerate(e: FormEvent) {
    e.preventDefault();
    if (genPassphrase.trim().length < 6) return;
    action.run(async () => {
      await createAndSaveKeyPair(genPassphrase, genLabel.trim() || t("主私钥", "Primary Key"), genSyncCloud, demo);
      setGenPassphrase("");
      await refreshState();
    }, t("SM2 国密公私钥已生成，私钥已用保护口令加密存放在本机，公钥已注册。", "SM2 keypair generated and registered."));
  }

  function handleUnlock(e: FormEvent) {
    e.preventDefault();
    if (!unlockPass) return;
    action.run(async () => {
      await unlockLocalOrCloudKey(unlockPass, demo);
      setUnlockPass("");
      await refreshState();
    }, t("本机 SM2 私钥已解锁到浏览器内存。", "Private key unlocked in browser memory."));
  }

  function handleImport(e: FormEvent) {
    e.preventDefault();
    if (!importText.trim() || !importPass) return;
    action.run(async () => {
      await importPrivateKeyBackup(importText, importPass, genSyncCloud, demo);
      setImportText("");
      setImportPass("");
      await refreshState();
    }, t("密钥备份已导入并解锁。", "Key backup imported and unlocked."));
  }

  function handleDownloadBackup() {
    if (!localRing) return;
    const blob = new Blob([JSON.stringify(localRing, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `xingyu-sm2-${localRing.fingerprint.slice(0, 8)}.xingyu-key.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleAddCollab(e: FormEvent) {
    e.preventDefault();
    const clean = collabPubHex.trim().toLowerCase();
    const fp = sm2Fingerprint(clean);
    action.run(async () => {
      if (!sm2ValidatePublic(clean)) {
        throw new Error(t("无效的 SM2 公钥（需 130 位十六进制 04...）", "Invalid SM2 public key (expected 130-char 04... hex)."));
      }
      const next: RecipientPublicKey = {
        kid: `collab-${fp.slice(0, 12)}`,
        publicKey: clean,
        fingerprint: fp,
        label: collabLabel.trim() || fp.slice(0, 8),
      };
      if (!demo) {
        await registerServerE2EEKey({
          kid: next.kid,
          label: next.label ?? next.kid,
          public_key: next.publicKey,
        }).catch(() => null);
      }
      const merged = [next, ...extraRecipients.filter(r => r.publicKey !== next.publicKey)];
      setExtraRecipients(merged);
      writeExtraRecipients(merged);
      setCollabLabel("");
      setCollabPubHex("");
      await refreshState();
    }, t("协作者公钥已加入受信接收方清单。", "Collaborator public key added."));
  }

  function handleRemoveCollab(pubHex: string) {
    const merged = extraRecipients.filter(r => r.publicKey !== pubHex);
    setExtraRecipients(merged);
    writeExtraRecipients(merged);
  }

  function handleRevokeServerKey(kid: string) {
    if (!window.confirm(t(
      `确定将密钥 ${kid} 标记为「已吊销 (revoked)」？\n吊销后新加密与 MCP 将不再使用它；如果老文档仍用它加密，请先解锁并用下方「一键轮换并重加密」迁移后再吊销。`,
      `Revoke key ${kid}? New docs and MCP will stop using it. Rotate first if you still need to re-encrypt old docs.`,
    ))) {
      return;
    }
    action.run(async () => {
      if (!demo) await revokeServerE2EEKey(kid);
      if (session?.kid === kid) {
        await clearLocalKeyAndLock();
      }
      await refreshState();
    }, t(`密钥 ${kid} 已吊销作废。`, `Key ${kid} revoked.`));
  }

  function handleRotate(e: FormEvent) {
    e.preventDefault();
    if (!session || rotPass.trim().length < 6) return;
    action.run(async () => {
      if (demo) {
        await createAndSaveKeyPair(rotPass, rotLabel.trim() || session.label, rotSyncCloud, true);
        setMcpStatus({ unlocked: false });
        setRotPass("");
        await refreshState();
        return;
      }
      const res = await rotateAllKeysAndDocuments({
        newPassphrase: rotPass,
        label: rotLabel.trim() || session.label,
        syncBackup: rotSyncCloud,
        purgePlaintextHistory: rotPurgeHistory,
        revokeOldKey: rotRevokeOld,
        extraRecipients,
      });
      setRotPass("");
      await refreshState();
      if (res.skippedDocs > 0) {
        throw new Error(
          t(
            `已轮换 ${res.rotatedDocs} 篇文档，但有 ${res.skippedDocs} 篇因不属于当前私钥而跳过。`,
            `Rotated ${res.rotatedDocs} docs; skipped ${res.skippedDocs} docs sealed for other keys.`,
          ),
        );
      }
    }, t("主密钥更换完成：全部私密内容已用新公钥重加密，旧密钥已作废并已清空云端 MCP 缓存。", "Key rotated and all E2EE docs re-encrypted."));
  }

  function handleEnableMcp() {
    action.run(async () => {
      if (demo) {
        setMcpStatus({
          unlocked: true,
          kid: session?.kid,
          fingerprint: session?.fingerprint,
          expires_at: new Date(Date.now() + mcpTtl * 60_000).toISOString(),
        });
        return;
      }
      const st = await enableMCPUnlock(mcpTtl, session);
      setMcpStatus(st);
    }, t(`已临时授权云端 AI 内存解锁 ${mcpTtl} 分钟（只存内存，不落盘）。`, `Cloud AI RAM unlock enabled for ${mcpTtl}m.`));
  }

  function handleDisableMcp() {
    action.run(async () => {
      if (!demo) await disableMCPUnlock();
      setMcpStatus({ unlocked: false });
    }, t("云端 AI 临时私钥已从内存擦除，私密内容恢复 [E2EE_LOCKED]。", "Cloud AI key wiped from RAM."));
  }

  return <div className="st-stack">
    <section className="st-panel st-stack">
      <div className="cm-between">
        <div>
          <h2 className="st-title">{t("国密零知识密钥环 (SM2 + SM4-CTR-SM3)", "Guomi Zero-Knowledge KeyRing")}</h2>
          <p className="st-muted" style={{ marginTop: 4 }}>
            {t("系统没有内置默认密钥——公私钥完全在您本机浏览器随机生成。若发现私钥泄露，可使用下方「主密钥更换与泄露应急轮换」重加密全部文稿并吊销旧密钥。", "No default key exists; your SM2 pair is randomly generated client-side. Rotate & revoke immediately below if leaked.")}
          </p>
        </div>
        <span className="cm-badge">
          {session ? t("已解锁 · RAM", "Unlocked") : localRing ? t("本机已锁", "Locked locally") : t("未配置密钥", "No key")}
        </span>
      </div>

      {session && <div className="cm-stack">
        <Line title={t("当前激活私钥", "Active key ID")}>
          <code>{session.kid}</code> · <span className="st-muted">{session.label}</span>
        </Line>
        <Line title={t("SM2 公钥指纹", "Fingerprint")}>
          <code>{session.fingerprint}</code>
          <Copy value={session.publicHex} t={t} />
        </Line>
        <Line title={t("SM2 私钥（64位，仅存本机）", "SM2 Private Key (64-hex)")}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <code style={{ wordBreak: "break-all" }}>
              {showPrivateHex ? session.privateHex : "•".repeat(32) + " (" + t("默认隐藏，点击右侧显示或复制", "hidden; click reveal or copy") + ")"}
            </code>
            <button type="button" className="st-btn" onClick={() => setShowPrivateHex(v => !v)}>
              {showPrivateHex ? t("隐藏私钥", "Hide") : t("显示私钥", "Reveal")}
            </button>
            <Copy value={session.privateHex} t={t} />
          </div>
        </Line>
        <Line title={t("Windows MCP 环境变量", "Windows MCP Env Var")}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <code style={{ fontSize: 12 }}>
              {`setx XINGYU_E2EE_PRIVATE_KEY "${showPrivateHex ? session.privateHex : session.privateHex.slice(0, 8) + "••••"}"`}
            </code>
            <Copy value={`setx XINGYU_E2EE_PRIVATE_KEY "${session.privateHex}"`} t={t} />
          </div>
        </Line>
        <p className="st-muted" style={{ margin: 0, fontSize: 12 }}>
          {t("安全提示：64 位 SM2 私钥与 .xingyu-key.json 均等价于您全部私密文章与密码卡的最高权限，请妥善保存在本地安全环境（或 Windows 环境变量 XINGYU_E2EE_PRIVATE_KEY），切勿发送给他人或提交到 Git。", "Security note: treat your 64-hex SM2 private key as root access to all E2EE docs.")}
        </p>
        <div className="cm-row">
          <button type="button" className="st-btn" onClick={() => { setShowPrivateHex(false); setUnlockedKeySession(null); }}>
            {t("锁定内存私钥", "Lock RAM key")}
          </button>
          {localRing && <button type="button" className="st-btn" onClick={handleDownloadBackup}>
            {t("导出 .xingyu-key.json 备份", "Export backup JSON")}
          </button>}
          <button
            type="button"
            className="st-btn"
            onClick={() => action.run(() => clearLocalKeyAndLock().then(refreshState), t("本机密钥已清除。", "Local key removed."))}
          >
            {t("清除本机副本", "Clear local copy")}
          </button>
        </div>
      </div>}

      {!session && (localRing || serverKeys.some(k => k.encrypted_backup)) && <form className="cm-form" onSubmit={handleUnlock}>
        <Label title={t("使用保护口令解锁已有私钥", "Unlock local or cloud-wrapped key")}>
          <input
            className="st-field"
            type="password"
            value={unlockPass}
            onChange={e => setUnlockPass(e.target.value)}
            placeholder={t("输入生成密钥时设置的保护口令", "Passphrase")}
          />
        </Label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy || !unlockPass}>
          {t("解锁私钥", "Unlock Key")}
        </button>
      </form>}

      {!session && <form className="cm-form" onSubmit={handleGenerate}>
        <Label title={t("新建 SM2 主密钥名称", "New key label")}>
          <input className="st-field" value={genLabel} onChange={e => setGenLabel(e.target.value)} required />
        </Label>
        <Label title={t("保护口令（至少 6 位，用于 PBKDF2-HMAC-SM3 封装私钥）", "Passphrase (min 6 chars)")}>
          <input
            className="st-field"
            type="password"
            value={genPassphrase}
            onChange={e => setGenPassphrase(e.target.value)}
            minLength={6}
            required
            placeholder={t("用于跨设备加密恢复与本机解锁", "Used to wrap private key locally")}
          />
        </Label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={genSyncCloud} onChange={e => setGenSyncCloud(e.target.checked)} />
          {t("将口令加密后的密钥包同步到服务器（无口令无法解密，支持跨设备恢复）", "Sync passphrase-wrapped backup to server for multi-device recovery")}
        </label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy || genPassphrase.trim().length < 6}>
          {t("生成国密公私钥对", "Generate SM2 KeyPair")}
        </button>
      </form>}
    </section>

    <section className="st-panel st-stack">
      <div className="cm-between">
        <div>
          <h2 className="st-title">{t("云端 AI / MCP 临时授权（只读内存租约）", "Cloud AI / MCP Ephemeral RAM Unlock")}</h2>
          <p className="st-muted" style={{ marginTop: 4 }}>
            {t("默认保持严格零知识：ChatGPT 等外部 MCP 只能看到 [E2EE_LOCKED]。开启临时授权后，仅在引擎 RAM 中暂存私钥与搜索种子（不写数据库/磁盘/日志），使云端 AI 可以向量检索并读取私密文档，到期自动擦除。", "Default is locked ([E2EE_LOCKED]). Granting a RAM-only TTL lease lets MCP tools decrypt private vectors and docs during the session without persisting the key.")}
          </p>
        </div>
        <span className="cm-badge">{mcpStatus.unlocked ? t("AI 可检索已解锁", "MCP Unlocked") : t("默认已锁定", "Locked")}</span>
      </div>
      {mcpStatus.unlocked ? (
        <div className="cm-row">
          <span className="st-muted">
            {t("租约到期：", "Expires: ")}
            <code>{mcpStatus.expires_at ? new Date(mcpStatus.expires_at).toLocaleString() : "-"}</code>
          </span>
          <button type="button" className="st-btn st-primary" onClick={handleDisableMcp} disabled={action.busy}>
            {t("立即撤销并擦除内存私钥", "Lock MCP Now")}
          </button>
        </div>
      ) : (
        <div className="cm-row">
          {[15, 30, 60].map(m => (
            <button
              key={m}
              type="button"
              className="st-btn"
              aria-pressed={mcpTtl === m}
              onClick={() => setMcpTtl(m as 15 | 30 | 60)}
            >
              {m} {t("分钟", "min")}
            </button>
          ))}
          <button type="button" className="st-btn st-primary" disabled={action.busy || !session} onClick={handleEnableMcp}>
            {session ? t("授权云端 AI 临时解密", "Enable Ephemeral MCP Unlock") : t("请先在本页解锁本机私钥", "Unlock local key first")}
          </button>
        </div>
      )}
    </section>

    <section className="st-panel st-stack">
      <h2 className="st-title">{t("导入私钥备份或协作者公钥", "Import Backup & Collaborator Keys")}</h2>
      <form className="cm-form" onSubmit={handleImport}>
        <Label title={t("粘贴 .xingyu-key.json 内容或 64 位 SM2 十六进制私钥", "Backup JSON or 64-hex private key")}>
          <textarea
            className="st-field"
            rows={3}
            value={importText}
            onChange={e => setImportText(e.target.value)}
            placeholder='{"v":1,"type":"xingyu-keyring-backup",...}'
          />
        </Label>
        <Label title={t("备份解密口令（或新设定的本机锁口令）", "Backup or new passphrase")}>
          <input className="st-field" type="password" value={importPass} onChange={e => setImportPass(e.target.value)} />
        </Label>
        <button type="submit" className="st-btn" disabled={action.busy || !importText.trim() || !importPass}>
          {t("导入并解锁", "Import Key")}
        </button>
      </form>

      <form className="cm-form" onSubmit={handleAddCollab}>
        <Label title={t("协作者名称", "Recipient label")}>
          <input className="st-field" value={collabLabel} onChange={e => setCollabLabel(e.target.value)} placeholder={t("例如：运维伙伴 / 备用硬件", "e.g. Ops Partner")} />
        </Label>
        <Label title={t("协作者 SM2 公钥（04 开头 130 位十六进制）", "SM2 Public Key (130 hex chars)")}>
          <input className="st-field" value={collabPubHex} onChange={e => setCollabPubHex(e.target.value)} placeholder="04..." />
        </Label>
        <button type="submit" className="st-btn" disabled={action.busy || !collabPubHex.trim()}>
          {t("加入受信接收方清单", "Add Recipient Key")}
        </button>
      </form>

      {extraRecipients.length > 0 && <div className="cm-list">
        {extraRecipients.map(r => (
          <div key={r.publicKey} className="cm-list-item">
            <div>
              <strong>{r.label || r.kid}</strong>
              <p className="st-muted"><code>{r.fingerprint}</code> · {r.publicKey.slice(0, 18)}…</p>
            </div>
            <button type="button" className="cm-action" onClick={() => handleRemoveCollab(r.publicKey)}>
              {t("移除", "Remove")}
            </button>
          </div>
        ))}
      </div>}

      {serverKeys.length > 0 && <div className="cm-list">
        {serverKeys.map(k => (
          <div key={k.id} className="cm-list-item">
            <div>
              <strong>{k.label}</strong> · <span className="cm-badge">{k.status === "active" ? t("使用中 (active)", "active") : k.status === "revoked" ? t("已吊销 (revoked)", "revoked") : t("已轮换 (rotated)", "rotated")}</span>
              <p className="st-muted"><code>{k.kid}</code> · fp <code>{k.fingerprint}</code></p>
            </div>
            <div className="cm-row">
              <Copy value={k.public_key} t={t} />
              {k.status === "active" && (
                <button
                  type="button"
                  className="cm-action"
                  disabled={action.busy}
                  onClick={() => handleRevokeServerKey(k.kid)}
                >
                  {t("吊销（作废）", "Revoke")}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>}
    </section>

    <section className="st-panel st-stack">
      <h2 className="st-title">{t("密钥更换与泄露应急轮换", "Key Replacement & Compromise Rotation")}</h2>
      <p className="st-muted">
        {t("发现私钥泄露或需要定期换密时：先确保当前私钥已解锁，生成新一对 SM2 密钥后，浏览器会在本地解开全部私密文章与行内/卡片密文并用新公钥重加密，同时刷新盲化向量分片，旧私钥立刻失效，无法再解最新密文。", "Unlock current key first, then generate a fresh SM2 keypair to re-seal all docs & inline secrets, refresh search vectors, and invalidate the leaked key.")}
      </p>
      <form className="cm-form" onSubmit={handleRotate}>
        <Label title={t("新密钥名称", "New key label")}>
          <input className="st-field" value={rotLabel} onChange={e => setRotLabel(e.target.value)} placeholder={t("例如：2026-Q4 更换主密钥", "2026-Q4 Primary")} />
        </Label>
        <Label title={t("新保护口令（至少 6 位）", "New passphrase")}>
          <input className="st-field" type="password" minLength={6} required value={rotPass} onChange={e => setRotPass(e.target.value)} />
        </Label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={rotRevokeOld} onChange={e => setRotRevokeOld(e.target.checked)} />
          {t("按私钥泄露处理：立即将旧密钥标记为「已吊销 (revoked)」并清空云端 MCP 内存私钥（推荐）", "Mark old key as revoked and wipe Cloud MCP RAM lease")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={rotPurgeHistory} onChange={e => setRotPurgeHistory(e.target.checked)} />
          {t("同时清空所有旧版历史版本快照与遗留明文分片（防旧密钥解开历史快照，推荐）", "Purge old document_versions history during rotation")}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={rotSyncCloud} onChange={e => setRotSyncCloud(e.target.checked)} />
          {t("同步新的口令加密密钥备份到服务器", "Sync new wrapped backup")}
        </label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy || !session || rotPass.trim().length < 6}>
          {session ? t("一键更换密钥并重加密全部私密内容", "Rotate Key & Re-encrypt All") : t("请先在本页顶部解锁当前私钥后再更换", "Unlock current key above first")}
        </button>
      </form>
    </section>

    <section className="st-panel st-stack">
      <div className="cm-between">
        <div>
          <h2 className="st-title">{t("老数据存量加密与组件加固", "Legacy Data Encryption & Secret Scan")}</h2>
          <p className="st-muted" style={{ marginTop: 4 }}>
            {t("在知识库空间页点击「🔐 存量加密」，可多选历史普通文章批量转为全篇 SM2+SM4 私密文档，或自动扫描其中明文密码、Token 与数据库连接串并原地转换为交互式国密密码组件（支持同步销毁旧历史明文版本）。", "Open Library and click Encrypt Legacy to batch-seal full articles or scan credentials into interactive Vault cards.")}
          </p>
        </div>
        <a className="st-btn st-primary" href={studioUrl("library", demo)} data-route-transition="none">
          {t("前往知识库迁移老数据", "Open Library Migration")}
        </a>
      </div>
    </section>

    {action.feedback}
  </div>;
}
