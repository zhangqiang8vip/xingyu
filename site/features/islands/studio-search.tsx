import { useCallback, useMemo, useState } from "react";
import { Icon } from "./icons";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { writingApi } from "./writing/api";
import { useRead, useTask, Pending } from "./writing/common";
import { readDemo } from "./writing/demo";

type Hit = { document_id: string; space_id: string; title: string; snippet: string };

export default function Search({ demo, locale: { lang, t } }: StudioProps) {
  const api = useMemo(() => writingApi(demo,lang), [demo,lang]);
  const spaces = useRead(useCallback(() => api.spaces(),[api]));
  const action = useTask(t);
  const [space, setSpace] = useState("");
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Hit[]>();
  async function submit() {
    const q = term.trim();
    if (!q) return;
    setHits(undefined);
    if (demo) {
      const records = readDemo(lang).documents.filter(d => (!space || d.space_id === space) &&
        [d.title, d.summary, d.content_markdown, ...d.tags].join("\n").toLowerCase().includes(q.toLowerCase()));
      setHits(records.map(d => ({ document_id: d.id, space_id: d.space_id, title: d.title, snippet: d.content_markdown })));
    } else {
      const result = await request<{hits: Hit[] | null}>("/api/v1/search", {
        method:"POST", body:JSON.stringify({ query: q, space_ids: space ? [space] : [], top_k: 20 }),
      });
      setHits(Array.from(new Map((result.hits ?? []).map(h => [h.document_id,h])).values()));
    }
  }
  return <section className="st-panel st-stack">
    <h1 className="st-title">{t("搜索知识库", "Search your library")}</h1>
    <form className="st-row st-form-line" onSubmit={e => { e.preventDefault(); void action.run(submit); }}>
      <input autoFocus className="st-field" type="search" placeholder={t("输入标题、关键词或正文片段", "Title, keyword or passage")}
        aria-label={t("关键词","Search query")} value={term} disabled={action.busy} onChange={e => {setTerm(e.target.value); setHits(undefined);}} />
      <select className="st-field" value={space} disabled={action.busy} onChange={e => { setSpace(e.target.value); setHits(undefined); }} aria-label={t("范围","Scope")}>
        <option value="">{t("全部空间","All spaces")}</option>
        {spaces.data?.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <button type="submit" className="st-btn st-primary" disabled={!term.trim() || action.busy}><Icon name="search" size={16} />{t("搜索","Search")}</button>
    </form>
    {action.error && <p role="alert">{action.error}</p>}
    {spaces.error && <Pending state={spaces} t={t}/>}
    {action.busy && <p role="status">{t("搜索中…","Searching…")}</p>}
    {hits ? <div>
      <p role="status" className="st-muted">{t("找到文档","Documents found")} · {hits.length}</p>
      {hits.map(hit => <a key={hit.document_id} className="st-match" data-route-transition="none"
        href={studioUrl("editor",demo,{doc:hit.document_id,space:hit.space_id})}>
        <strong>{hit.title}</strong><p>{hit.snippet}</p>
      </a>)}
    </div> : <p className="st-muted">{t("搜索结果仅包含你有权限阅读的文档。", "Only documents you can access appear in results.")}</p>}
  </section>;
}
