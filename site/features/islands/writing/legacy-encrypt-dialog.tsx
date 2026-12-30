"use client";

import { useEffect, useMemo, useState } from "react";
import { syncBlindedSearchIndex } from "@/features/crypto/client-sync";
import {
  replaceFindingsWithVaultBlocksAsync,
  scanLegacySensitiveSegments,
  type SensitiveFinding,
} from "@/features/crypto/legacy-upgrade";
import {
  detectSuiteFromPublicKey,
  getUnlockedKeySession,
  keySuiteOf,
  sealE2eeDocumentAsync,
  subscribeKeySession,
  type DocumentSecretPayload,
  type UnlockedKeyIdentity,
} from "@/features/crypto/vault";
import type { Writer } from "./api";
import { Modal } from "./common";
import type { Summary } from "./demo";
import { KeyUnlockBox, loadKnownRecipients } from "./vault-dialog";

type UpgradeResult = {
  id: string;
  title: string;
  status: "encrypted" | "vaulted" | "skipped" | "error";
  detail: string;
};

/**
 * Unified legacy-data E2EE upgrade dialog:
 * - In Library mode (`docs` list): batch encrypt entire old articles OR scan & wrap secrets into Vault components.
 * - In Editor mode (`editorMarkdown`): scan active draft in-place and convert picked sensitive lines into `xingyu-vault`.
 */
export function LegacyEncryptDialog({
  api,
  docs,
  editorMarkdown,
  onApplyEditorMarkdown,
  onCompletedDocs,
  onClose,
}: {
  api: Writer;
  docs?: Summary[];
  editorMarkdown?: string;
  onApplyEditorMarkdown?: (nextMarkdown: string, sealedCount: number) => void;
  onCompletedDocs?: () => void;
  onClose: () => void;
}) {
  const { t, demo } = api;
  const isSingleDraft = typeof editorMarkdown === "string";
  const [session, setSession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());

  useEffect(() => {
    return subscribeKeySession(() => setSession(getUnlockedKeySession()));
  }, []);

  // ---------- Single Editor Draft Scan Mode ----------
  const findings = useMemo<SensitiveFinding[]>(
    () => (isSingleDraft ? scanLegacySensitiveSegments(editorMarkdown) : []),
    [isSingleDraft, editorMarkdown],
  );
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>(() =>
    findings.map(f => f.id),
  );

  // ---------- Batch Library Docs Mode ----------
  const plainDocs = useMemo(
    () => (docs ?? []).filter(d => !d.e2ee_enabled),
    [docs],
  );
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>(() =>
    plainDocs.slice(0, 10).map(d => d.id),
  );
  const [upgradeMode, setUpgradeMode] = useState<"full" | "vault_only">("full");
  const [purgeHistory, setPurgeHistory] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [results, setResults] = useState<UpgradeResult[]>([]);
  const [err, setErr] = useState("");

  function toggleFinding(id: string) {
    setSelectedFindingIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }

  function toggleDoc(id: string) {
    setSelectedDocIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }

  async function applyDraftFindings() {
    if (!session || !onApplyEditorMarkdown || busy) return;
    setBusy(true);
    setErr("");
    try {
      const suite = keySuiteOf(session);
      const recipients = loadKnownRecipients(session).filter(r => (r.suite ?? detectSuiteFromPublicKey(r.publicKey)) === suite);
      const { markdown, sealedCount } = await replaceFindingsWithVaultBlocksAsync(
        editorMarkdown ?? "",
        findings,
        selectedFindingIds,
        recipients,
      );
      onApplyEditorMarkdown(markdown, sealedCount);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runBatchMigration() {
    if (!session || selectedDocIds.length === 0 || busy) return;
    setBusy(true);
    setErr("");
    setResults([]);
    const suite = keySuiteOf(session);
    const recipients = loadKnownRecipients(session).filter(r => (r.suite ?? detectSuiteFromPublicKey(r.publicKey)) === suite);
    const log: UpgradeResult[] = [];

    try {
      for (let i = 0; i < selectedDocIds.length; i++) {
        const docId = selectedDocIds[i]!;
        const meta = plainDocs.find(d => d.id === docId);
        const label = meta?.title || docId.slice(0, 8);
        setProgressText(t(`正在处理 (${i + 1}/${selectedDocIds.length})：${label}`, `Processing (${i + 1}/${selectedDocIds.length}): ${label}`));

        try {
          const full = await api.get(docId);
          if (full.e2ee_enabled) {
            log.push({ id: docId, title: full.title, status: "skipped", detail: t("已处于加密态", "Already E2EE") });
            continue;
          }

          if (upgradeMode === "full") {
            const payload: DocumentSecretPayload = {
              title: full.title,
              summary: full.summary ?? "",
              tags: full.tags ?? [],
              content_markdown: full.content_markdown,
            };
            const env = await sealE2eeDocumentAsync(payload, recipients);
            const saved = await api.save({
              title: env.mask_title,
              space_id: full.space_id,
              content_markdown: JSON.stringify(env),
              summary: "",
              tags: [],
              e2ee_enabled: true,
              e2ee_kid: env.kid,
              e2ee_alg: env.suite,
            }, full);

            let extra = "";
            if (!demo) {
              const vecCount = await syncBlindedSearchIndex(saved.id, payload, session, recipients).catch(() => 0);
              extra = vecCount > 0 ? t(` · 同步 ${vecCount} 个盲化检索分片`, ` · ${vecCount} blind chunks`) : "";
            }
            if (purgeHistory) {
              const purged = await api.purgePlaintext(saved.id).catch(() => 0);
              if (purged > 0) extra += t(` · 销毁 ${purged} 条明文历史`, ` · purged ${purged} old versions`);
            }
            log.push({
              id: docId,
              title: full.title,
              status: "encrypted",
              detail: t("整文端到端加密完成", "Sealed as E2EE") + extra,
            });
          } else {
            const detected = scanLegacySensitiveSegments(full.content_markdown);
            if (detected.length === 0) {
              log.push({
                id: docId,
                title: full.title,
                status: "skipped",
                detail: t("未扫描到明显的密码 / Token / DSN", "No obvious secrets found"),
              });
              continue;
            }
            const { markdown, sealedCount } = await replaceFindingsWithVaultBlocksAsync(
              full.content_markdown,
              detected,
              detected.map(d => d.id),
              recipients,
            );
            const saved = await api.save({
              title: full.title,
              space_id: full.space_id,
              content_markdown: markdown,
              summary: full.summary ?? "",
              tags: full.tags ?? [],
            }, full);

            let extra = "";
            if (purgeHistory && sealedCount > 0) {
              const purged = await api.purgePlaintext(saved.id).catch(() => 0);
              if (purged > 0) extra = t(` · 已清理 ${purged} 条明文历史`, ` · purged ${purged} old versions`);
            }
            log.push({
              id: docId,
              title: full.title,
              status: "vaulted",
              detail: t(`已将 ${sealedCount} 处敏感片段转为密码卡`, `Converted ${sealedCount} secrets to Vault cards`) + extra,
            });
          }
        } catch (itemErr) {
          log.push({
            id: docId,
            title: label,
            status: "error",
            detail: itemErr instanceof Error ? itemErr.message : String(itemErr),
          });
        }
        setResults([...log]);
      }
      onCompletedDocs?.();
    } catch (outerErr) {
      setErr(outerErr instanceof Error ? outerErr.message : String(outerErr));
    } finally {
      setBusy(false);
      setProgressText("");
    }
  }

  return (
    <Modal
      title={
        isSingleDraft
          ? t("扫描老文档敏感信息并转为国密密码卡", "Scan & Seal Legacy Secrets")
          : t("存量老文档加密迁移（整文加密 / 组件加固）", "Upgrade Legacy Documents (Full E2EE or Vault Cards)")
      }
      t={t}
      busy={busy}
      close={onClose}
    >
      {!session ? (
        <KeyUnlockBox
          demo={demo}
          t={t}
          title={t("先解锁本机 SM2 私钥再加密老数据", "Unlock SM2 Key First")}
          subtitle={t("加密与扫描全在浏览器内存完成，私钥与敏感内容不会以明文上传。", "All scanning & SM2+SM4 encryption runs client-side.")}
          onUnlocked={setSession}
          onCancel={onClose}
        />
      ) : isSingleDraft ? (
        <div style={{ display: "grid", gap: 12 }}>
          <p className="st-muted" style={{ margin: 0, fontSize: 13 }}>
            {findings.length > 0
              ? t(`共检测到 ${findings.length} 处疑似密码、Token、连接串或私钥块。勾选后将原地替换为国密密码组件（文章其余部分保持可读）。`, `Detected ${findings.length} secret(s). Selected items will become interactive Vault cards.`)
              : t("未扫描到明显的明文密钥 / 连接串 / 私钥块。您也可以直接在编辑器拖选任意文字点击「🔒 加密选中」原地加密。", "No obvious credentials detected. You can also highlight any text in editor and click Encrypt Selection.")}
          </p>
          {findings.length > 0 && (
            <div style={{ maxHeight: 260, overflowY: "auto", display: "grid", gap: 8 }}>
              {findings.map(f => (
                <label
                  key={f.id}
                  style={{ display: "flex", gap: 10, padding: "8px 10px", borderRadius: 10, border: "1px solid var(--line, #e2ded6)", alignItems: "flex-start", fontSize: 13 }}
                >
                  <input
                    type="checkbox"
                    checked={selectedFindingIds.includes(f.id)}
                    onChange={() => toggleFinding(f.id)}
                    style={{ marginTop: 3 }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <strong>{f.label}</strong> · <span className="st-muted">L{f.lineStart}{f.lineEnd > f.lineStart ? `–${f.lineEnd}` : ""}</span>
                    <div style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 12, opacity: 0.85, wordBreak: "break-all", marginTop: 2 }}>
                      {f.maskedPreview}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          )}
          <div className="wr-modal-foot">
            <button type="button" className="st-btn" onClick={onClose}>{t("取消", "Cancel")}</button>
            {findings.length > 0 && (
              <button
                type="button"
                className="st-btn st-primary"
                disabled={selectedFindingIds.length === 0}
                onClick={applyDraftFindings}
              >
                🔐 {t(`一键转为 ${selectedFindingIds.length} 个加密组件`, `Seal ${selectedFindingIds.length} Items`)}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          <div className="wr-modes" role="group" aria-label={t("迁移模式", "Upgrade mode")}>
            <button type="button" aria-pressed={upgradeMode === "full"} disabled={busy} onClick={() => setUpgradeMode("full")}>
              🔐 {t("整文端到端加密 (SM2+SM4)", "Full Document E2EE")}
            </button>
            <button type="button" aria-pressed={upgradeMode === "vault_only"} disabled={busy} onClick={() => setUpgradeMode("vault_only")}>
              🧩 {t("仅加密敏感行转为组件（文章留明文）", "Scan Secrets -> Vault Cards Only")}
            </button>
          </div>
          <p className="st-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {upgradeMode === "full"
              ? t("把选中的普通老文档整篇封装为密文（库内变为脱敏标题 + SM4 密文），同时建立盲化检索索引，并禁止公开发布。", "Encrypts entire doc body, title, summary, and tags client-side and syncs blinded search vectors.")
              : t("保持老文档正常明文阅读、协同与可发布，仅自动扫描其中的密码/Token/连接串/PEM私钥并替换为国密密码卡。", "Keeps docs standard/collaborative while replacing detected credentials with Vault cards.")}
          </p>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5 }}>
            <strong>{t(`可选普通文档（${plainDocs.length} 篇）`, `Plaintext docs (${plainDocs.length})`)}</strong>
            {plainDocs.length > 0 && (
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="cm-action" disabled={busy} onClick={() => setSelectedDocIds(plainDocs.map(d => d.id))}>
                  {t("全选", "Select all")}
                </button>
                <button type="button" className="cm-action" disabled={busy} onClick={() => setSelectedDocIds([])}>
                  {t("清空", "Clear")}
                </button>
              </div>
            )}
          </div>

          {plainDocs.length === 0 ? (
            <p className="st-muted">{t("当前空间内没有未加密的普通文档了。", "All documents in this space are already encrypted.")}</p>
          ) : (
            <div style={{ maxHeight: 200, overflowY: "auto", display: "grid", gap: 6, padding: 2 }}>
              {plainDocs.map(d => (
                <label
                  key={d.id}
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--line, #e2ded6)", fontSize: 13 }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={selectedDocIds.includes(d.id)}
                      onChange={() => toggleDoc(d.id)}
                    />
                    <span className="ok-line-1">{d.title}</span>
                  </span>
                  <span className="wr-ver-pill">v{d.head_version}</span>
                </label>
              ))}
            </div>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            <input type="checkbox" disabled={busy} checked={purgeHistory} onChange={e => setPurgeHistory(e.target.checked)} />
            {t("迁移后自动销毁这些文档此前留存的历史明文版本（推荐，防拖库溯源）", "Purge prior plaintext version snapshots after upgrade")}
          </label>

          {progressText && <p className="st-muted" role="status" style={{ margin: 0 }}>{progressText}</p>}
          {err && <p className="wr-alert" role="alert">{err}</p>}

          {results.length > 0 && (
            <div style={{ maxHeight: 140, overflowY: "auto", display: "grid", gap: 4, fontSize: 12.5, padding: 8, borderRadius: 8, background: "var(--surface-soft, #faf8f4)" }}>
              {results.map(r => (
                <div key={r.id}>
                  <strong>{r.status === "encrypted" ? "🔐" : r.status === "vaulted" ? "🧩" : r.status === "skipped" ? "➖" : "⚠️"} {r.title}</strong>
                  <span className="st-muted"> · {r.detail}</span>
                </div>
              ))}
            </div>
          )}

          <div className="wr-modal-foot">
            <button type="button" className="st-btn" disabled={busy} onClick={onClose}>
              {results.length > 0 ? t("完成并关闭", "Done") : t("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="st-btn st-primary"
              disabled={busy || selectedDocIds.length === 0}
              onClick={() => void runBatchMigration()}
            >
              {busy
                ? t("正在批量加密…", "Encrypting…")
                : upgradeMode === "full"
                  ? t(`一键整文加密 (${selectedDocIds.length} 篇)`, `Encrypt Full (${selectedDocIds.length})`)
                  : t(`扫描并转组件 (${selectedDocIds.length} 篇)`, `Upgrade Secrets (${selectedDocIds.length})`)}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
