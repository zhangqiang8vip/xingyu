import { useCallback, useEffect, useMemo, useState } from "react";
import { searchE2eeDocuments } from "@/features/crypto/client-sync";
import { getUnlockedKeySession, openE2eeDocumentAsync, parseE2eeDocument, parseInlineVaultToken, subscribeKeySession, type UnlockedKeyIdentity } from "@/features/crypto/vault";
import { Icon } from "./icons";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { SelectMenu } from "./ui-kit";
import { writingApi } from "./writing/api";
import { useRead, useTask, Pending } from "./writing/common";
import { readDemo } from "./writing/demo";
import { KeyUnlockBox } from "./writing/vault-dialog";

type Hit = { document_id: string; space_id: string; title: string; snippet: string; encrypted?: boolean };

function formatSearchSnippet(raw: string): string {
  const cleaned = raw
    .replace(/```xingyu-vault\s*\n([\s\S]*?)```/g, (_m, body: string) => {
      try {
        const parsed = JSON.parse(body.trim()) as { title?: string; hint?: string };
        const label = parsed.title?.trim() || "加密凭据";
        return parsed.hint?.trim() ? `[🔐 ${label}（${parsed.hint.trim()}）]` : `[🔐 ${label}]`;
      } catch {
        return "[🔐 加密凭据]";
      }
    })
    .replace(/`xyv1:([A-Za-z0-9_-]+)`/g, full => {
      const parsed = parseInlineVaultToken(full);
      return parsed?.title?.trim() ? `[🔐 ${parsed.title.trim()}]` : "••••••••";
    });
  return cleaned.replace(/\s+/g, " ").trim().slice(0, 180);
}

export default function Search({ demo, locale: { lang, t } }: StudioProps) {
  const api = useMemo(() => writingApi(demo,lang), [demo,lang]);
  const spaces = useRead(useCallback(() => api.spaces(),[api]));
  const action = useTask(t);
  const [space, setSpace] = useState("");
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Hit[]>();
  const [keySession, setKeySession] = useState<UnlockedKeyIdentity | null>(() => getUnlockedKeySession());
  const [showUnlock, setShowUnlock] = useState(false);

  useEffect(() => {
    return subscribeKeySession(() => setKeySession(getUnlockedKeySession()));
  }, []);

  async function submit() {
    const q = term.trim();
    if (!q) return;
    setHits(undefined);
    if (demo) {
      const needle = q.toLowerCase();
      const records: Hit[] = [];
      for (const d of readDemo(lang).documents) {
        if (space && d.space_id !== space) continue;
        if (d.e2ee_enabled) {
          const env = parseE2eeDocument(d.content_markdown);
          if (env && keySession) {
            try {
              const opened = await openE2eeDocumentAsync(env, keySession.privateHex);
              if ([opened.title, opened.summary, opened.content_markdown, ...opened.tags].join("\n").toLowerCase().includes(needle)) {
                records.push({ document_id: d.id, space_id: d.space_id, title: opened.title, snippet: formatSearchSnippet(opened.content_markdown), encrypted: true });
              }
            } catch { /* ignore locked with wrong key */ }
          }
          continue;
        }
        if ([d.title, d.summary, d.content_markdown, ...d.tags].join("\n").toLowerCase().includes(needle)) {
          records.push({ document_id: d.id, space_id: d.space_id, title: d.title, snippet: formatSearchSnippet(d.content_markdown) });
        }
      }
      setHits(records);
    } else {
      const [regularRes, e2eeHits] = await Promise.all([
        request<{ hits: Hit[] | null }>("/api/v1/search", {
          method: "POST", body: JSON.stringify({ query: q, space_ids: space ? [space] : [], top_k: 20 }),
        }),
        keySession ? searchE2eeDocuments(q, keySession).catch(() => []) : Promise.resolve([]),
      ]);
      const merged = new Map<string, Hit>();
      for (const h of e2eeHits) {
        if (space && h.space_id !== space) continue;
        if (!merged.has(h.document_id)) {
          merged.set(h.document_id, {
            document_id: h.document_id,
            space_id: h.space_id,
            title: h.title,
            snippet: formatSearchSnippet(h.snippet),
            encrypted: true,
          });
        }
      }
      for (const h of regularRes.hits ?? []) {
        if (!merged.has(h.document_id)) merged.set(h.document_id, { ...h, snippet: formatSearchSnippet(h.snippet) });
      }
      setHits(Array.from(merged.values()));
    }
  }
  return <section className="st-panel st-stack">
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <h1 className="st-title">{t("搜索知识库", "Search your library")}</h1>
      <button type="button" className="st-btn" onClick={() => setShowUnlock(v => !v)}>
        {keySession
          ? `🔐 ${t("私密检索已开启", "E2EE Search Active")} (${keySession.fingerprint.slice(0, 8)})`
          : `🔒 ${t("解锁以联合搜索私密文章", "Unlock for E2EE Search")}`}
      </button>
    </div>
    {showUnlock && !keySession && (
      <div style={{ padding: 16, borderRadius: 12, border: "1px solid var(--line, #e2ded6)" }}>
        <KeyUnlockBox
          demo={demo}
          t={t}
          onUnlocked={id => {
            setKeySession(id);
            setShowUnlock(false);
          }}
          onCancel={() => setShowUnlock(false)}
        />
      </div>
    )}
    <form className="st-row st-form-line" onSubmit={e => { e.preventDefault(); void action.run(submit); }}>
      <input autoFocus className="st-field" type="search" placeholder={t("输入标题、关键词或正文片段", "Title, keyword or passage")}
        aria-label={t("关键词","Search query")} value={term} disabled={action.busy} onChange={e => {setTerm(e.target.value); setHits(undefined);}} />
      <SelectMenu
        ariaLabel={t("范围","Scope")}
        value={space}
        disabled={action.busy}
        options={[
          { value: "", label: t("全部空间","All spaces"), icon: "compass" as const },
          ...(spaces.data ?? []).map(s => ({ value: s.id, label: s.name, icon: "layers" as const })),
        ]}
        onChange={next => { setSpace(next); setHits(undefined); }}
      />
      <button type="submit" className="st-btn st-primary" disabled={!term.trim() || action.busy}><Icon name="search" size={16} />{t("搜索","Search")}</button>
    </form>
    {action.error && <p role="alert">{action.error}</p>}
    {spaces.error && <Pending state={spaces} t={t}/>}
    {action.busy && <p role="status">{t("搜索中…","Searching…")}</p>}
    {hits ? <div className="st-stack" style={{ gap: 10 }}>
      <p role="status" className="st-muted">{t("找到匹配文档","Documents found")} · {hits.length}</p>
      {hits.map(hit => <div key={hit.document_id} className="st-match-card">
        <a className="st-match" data-route-transition="none" href={studioUrl("editor",demo,{doc:hit.document_id,space:hit.space_id})}>
          <div className="st-row" style={{ gap: 9 }}>
            <span className="st-doc-glyph" aria-hidden="true"><Icon name="page" size={17} /></span>
            <strong>{hit.encrypted ? "🔐 " : ""}{hit.title}</strong>
          </div>
          <p>{hit.snippet}</p>
        </a>
        <button
          type="button"
          className="st-btn"
          style={{ minHeight: 32, padding: "4px 11px", fontSize: 12.5 }}
          onClick={() => window.dispatchEvent(new CustomEvent("xingyu:read-doc", { detail: hit.document_id }))}
        >
          <Icon name="eye" size={14} />{t("阅读", "Read")}
        </button>
      </div>)}
    </div> : <div className="st-stack" style={{ gap: 10 }}>
      <p className="st-muted">{t("支持按标题、标签或正文全文检索，结果仅包含你有权限阅读的文档。也可以随时按 Ctrl + K 唤起全局快捷跳转。", "Search across titles, tags, and body text within your accessible spaces, or press Ctrl + K anytime to jump.")}</p>
    </div>}
  </section>;
}
