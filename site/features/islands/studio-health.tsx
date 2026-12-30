import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { ClampedProse, MiddleTruncate, WarmTooltip } from "./overflow-kit";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { SelectMenu } from "./ui-kit";
import { Tabs, useAction } from "./tools/shared";
import { writingApi } from "./writing/api";
import type { Summary } from "./writing/demo";
import type { Overview } from "./rooms/api";
import "./tools/tools.css";
import "./rooms/rooms.css";

type SearchMiss = { query_text: string; miss_count: number; last_seen: string };
type Relation = {
  id: string;
  source_document_id: string;
  target_document_id?: string;
  target_uri: string;
  relation_type: string;
  relation_status: string;
  created_at: string;
};
type StaleDoc = {
  document_id: string;
  title?: string;
  verified_until?: string;
  verify_interval_days?: number;
  notes?: string;
};

const RELATION_TYPES = [
  ["reference", "引用 (reference)", "Reference"],
  ["embed", "嵌入 (embed)", "Embed"],
  ["derived", "派生 (derived)", "Derived"],
  ["snapshot", "快照 (snapshot)", "Snapshot"],
  ["republish", "转载 (republish)", "Republish"],
] as const;

export default function Health(props: StudioProps) {
  const { demo, locale: { lang, t } } = props;
  const [tab, setTab] = useState("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [health, setHealth] = useState<Overview["knowledge_health"]>();
  const [stale, setStale] = useState<StaleDoc[]>([]);
  const [misses, setMisses] = useState<SearchMiss[]>([]);
  const [docs, setDocs] = useState<Summary[]>([]);
  const [selectedDoc, setSelectedDoc] = useState("");
  const [relations, setRelations] = useState<Relation[]>([]);
  const [relLoading, setRelLoading] = useState(false);
  const [addingRel, setAddingRel] = useState(false);
  const [targetDoc, setTargetDoc] = useState("");
  const [targetUri, setTargetUri] = useState("");
  const [relType, setRelType] = useState<string>("reference");
  const action = useAction();

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError("");
      try {
        const api = writingApi(demo, lang);
        const spaces = await api.spaces();
        const pages = await Promise.allSettled(spaces.slice(0, 4).map(s => api.documents(s.id)));
        const allDocs = pages.flatMap(p => p.status === "fulfilled" ? p.value : []);
        if (!active) return;
        setDocs(allDocs);
        if (allDocs[0]) setSelectedDoc(prev => prev || allDocs[0].id);

        if (demo) {
          setHealth({
            summary: { drifted_docs: 2, stale_documents: 2, open_proposals: 1, open_conflicts: 0 },
            drifted_docs: [
              { document_id: allDocs[0]?.id || "sea", title: allDocs[0]?.title || t("退潮以后，去捡一片海", "After Low Tide"), changed_files: ["site/features/islands/studio.tsx", "engine/internal/httpapi/rooms.go"] },
              { document_id: allDocs[1]?.id || "boat", title: allDocs[1]?.title || t("等最后一班渡船", "Waiting for the Last Ferry"), changed_files: ["site/features/islands/studio-navigation.tsx"] },
            ],
          });
          setStale([
            { document_id: allDocs[0]?.id || "sea", title: allDocs[0]?.title || t("退潮以后，去捡一片海", "After Low Tide"), verify_interval_days: 30, notes: t("超过 30 天未复核", "Overdue 30-day review") },
            { document_id: allDocs[2]?.id || "margin", title: allDocs[2]?.title || t("页边的空白留给谁", "Margins Left Open"), verify_interval_days: 14, notes: t("关联设计规范已更新", "Linked design spec updated") },
          ]);
          setMisses([
            { query_text: t("多端协作断网恢复机制", "Multi-device reconnect policy"), miss_count: 7, last_seen: new Date(Date.now() - 3600000).toISOString() },
            { query_text: t("Webhook 签名校验规范", "Webhook HMAC verification guide"), miss_count: 5, last_seen: new Date(Date.now() - 7200000).toISOString() },
            { query_text: t("文档组件注册表 schema", "Component registry JSON schema"), miss_count: 3, last_seen: new Date(Date.now() - 86400000).toISOString() },
          ]);
        } else {
          const [ov, st, sm] = await Promise.allSettled([
            request<Overview>("/api/v1/war-room/overview"),
            request<{ stale_documents: StaleDoc[] | null }>("/api/v1/verifications/stale"),
            request<{ search_misses: SearchMiss[] | null }>("/api/v1/analytics/search-misses"),
          ]);
          if (!active) return;
          if (ov.status === "fulfilled") setHealth(ov.value.knowledge_health);
          if (st.status === "fulfilled") setStale(st.value.stale_documents ?? []);
          if (sm.status === "fulfilled") setMisses(sm.value.search_misses ?? []);
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [demo, lang, t]);

  useEffect(() => {
    if (!selectedDoc) return;
    let active = true;
    async function loadRels() {
      setRelLoading(true);
      try {
        if (demo) {
          const other = docs.find(d => d.id !== selectedDoc);
          if (active) {
            setRelations([
              {
                id: "rel-demo-1",
                source_document_id: selectedDoc,
                target_document_id: other?.id,
                target_uri: other ? "xingyu://doc/" + other.id : "xingyu://doc/boat",
                relation_type: "reference",
                relation_status: "active",
                created_at: new Date(Date.now() - 86400000 * 2).toISOString(),
              },
              {
                id: "rel-demo-2",
                source_document_id: selectedDoc,
                target_uri: "https://modelcontextprotocol.io/specification",
                relation_type: "derived",
                relation_status: "active",
                created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
              },
            ]);
          }
        } else {
          const res = await request<{ relations: Relation[] | null }>("/api/v1/documents/" + encodeURIComponent(selectedDoc) + "/relations");
          if (active) setRelations(res.relations ?? []);
        }
      } catch {
        if (active) setRelations([]);
      } finally {
        if (active) setRelLoading(false);
      }
    }
    void loadRels();
    return () => { active = false; };
  }, [demo, selectedDoc, docs]);

  function createRelation() {
    if (!selectedDoc || (!targetDoc && !targetUri.trim()) || action.busy) return;
    const uri = targetUri.trim() || ("xingyu://doc/" + targetDoc);
    void action.run(async () => {
      if (demo) {
        setRelations(prev => [{
          id: crypto.randomUUID(),
          source_document_id: selectedDoc,
          target_document_id: targetDoc || undefined,
          target_uri: uri,
          relation_type: relType,
          relation_status: "active",
          created_at: new Date().toISOString(),
        }, ...prev]);
      } else {
        await request("/api/v1/documents/" + encodeURIComponent(selectedDoc) + "/relations", {
          method: "POST",
          body: JSON.stringify({
            target_document_id: targetDoc || undefined,
            target_uri: uri,
            relation_type: relType,
          }),
        });
        const res = await request<{ relations: Relation[] | null }>("/api/v1/documents/" + encodeURIComponent(selectedDoc) + "/relations");
        setRelations(res.relations ?? []);
      }
      setTargetDoc("");
      setTargetUri("");
      setAddingRel(false);
      return t("文档关联已建立。", "Document relation created.");
    });
  }

  const summary = health?.summary ?? { drifted_docs: 0, stale_documents: stale.length, open_proposals: 0, open_conflicts: 0 };
  const docTitle = (id?: string) => docs.find(d => d.id === id)?.title || id || "";

  return <div className="st-stack">
    <div className="rm-metrics">
      <div className="rm-metric">
        <small>{t("待同步文档", "Docs needing sync")}</small>
        <strong>{loading ? "—" : summary.drifted_docs}</strong>
        <span>{t("关联源码已变动", "Linked code changed")}</span>
      </div>
      <div className="rm-metric">
        <small>{t("待复核文档", "Stale verifications")}</small>
        <strong>{loading ? "—" : Math.max(summary.stale_documents, stale.length)}</strong>
        <span>{t("超出复核周期", "Past review interval")}</span>
      </div>
      <div className="rm-metric">
        <small>{t("待处理提案 / 冲突", "Proposals & conflicts")}</small>
        <strong>{loading ? "—" : summary.open_proposals + summary.open_conflicts}</strong>
        <span>{t("可前往审阅台处理", "Handle in Reviews")}</span>
      </div>
      <div className="rm-metric">
        <small>{t("搜索盲区", "Search misses")}</small>
        <strong>{loading ? "—" : misses.length}</strong>
        <span>{t("未命中任何文档的提问", "Zero-hit queries")}</span>
      </div>
    </div>

    {error && <p role="alert">{error}</p>}

    <Tabs
      labels={{
        overview: t("变更与过期巡检", "Sync & freshness"),
        relations: t("文档关联图谱", "Knowledge relations"),
        misses: t("搜索盲区", "Search misses"),
      }}
      active={tab}
      select={setTab}
    />

    {tab === "overview" && <div className="rm-grid">
      <section className="st-panel st-stack">
        <div className="rm-between">
          <h2 className="st-title">{t("文档变更提醒", "Docs needing sync")}</h2>
          <a className="st-muted" href={studioUrl("reviews", demo)} data-route-transition="none">{t("前往审阅台 →", "Open reviews →")}</a>
        </div>
        {!health?.drifted_docs?.length ? <p className="st-muted">{t("所有文档与代码库保持同步。", "All documents are aligned with code.")}</p> :
          health.drifted_docs.map(item => <div className="rm-card rm-card-warn" key={item.document_id}>
            <div className="rm-between" style={{ gap: 10 }}>
              <WarmTooltip label={item.title || docTitle(item.document_id)} onlyWhenTruncated>
                <strong className="ok-line-1" style={{ flex: 1 }}>{item.title || docTitle(item.document_id)}</strong>
              </WarmTooltip>
              <a className="st-btn" style={{ flexShrink: 0 }} href={studioUrl("editor", demo, { doc: item.document_id })} data-route-transition="none">
                <Icon name="pen" size={15} />{t("去更新", "Update")}
              </a>
            </div>
            <div className="rm-tags">
              {item.changed_files.slice(0, 6).map(file => (
                <span className="rm-code" key={file} style={{ maxWidth: 280 }}>
                  <MiddleTruncate text={file} tailChars={16} />
                </span>
              ))}
              {item.changed_files.length > 6 && (
                <span className="rm-code">+{item.changed_files.length - 6}</span>
              )}
            </div>
          </div>)}
      </section>

      <section className="st-panel st-stack">
        <h2 className="st-title">{t("待复核清单", "Stale verifications")}</h2>
        {!stale.length ? <p className="st-muted">{t("当前没有过期未复核的文档。", "No stale documents found.")}</p> :
          stale.map(item => <div className="rm-card" key={item.document_id}>
            <div className="rm-between" style={{ gap: 10 }}>
              <WarmTooltip label={item.title || docTitle(item.document_id)} onlyWhenTruncated>
                <strong className="ok-line-1" style={{ flex: 1 }}>{item.title || docTitle(item.document_id)}</strong>
              </WarmTooltip>
              {item.verify_interval_days && <span className="rm-tag" style={{ flexShrink: 0 }}>{item.verify_interval_days}{t(" 天周期", "d cycle")}</span>}
            </div>
            {item.notes && <ClampedProse text={item.notes} lines={2} charThreshold={110} lang={lang} className="st-muted" />}
            <a className="st-btn" href={studioUrl("reviews", demo)} data-route-transition="none">{t("标记复核", "Verify now")}</a>
          </div>)}
      </section>
    </div>}

    {tab === "relations" && <section className="st-panel st-stack">
      <div className="rm-between">
        <div>
          <h2 className="st-title">{t("文档关联图谱", "Document relations")}</h2>
          <p className="st-muted" style={{ marginTop: 4 }}>{t("梳理文档之间的引用、派生与快照脉络，供知识问答与上下文包精准溯源。", "Trace reference, derived, and snapshot links across documents for grounded retrieval.")}</p>
        </div>
        <button type="button" className={addingRel ? "st-btn" : "st-btn st-primary"} onClick={() => setAddingRel(v => !v)}>
          <Icon name={addingRel ? "close" : "link"} size={16} />{addingRel ? t("收起", "Cancel") : t("添加关联", "Add relation")}
        </button>
      </div>

      <label style={{ maxWidth: 440 }}>{t("当前查看文档", "Current document")}
        <SelectMenu
          ariaLabel={t("当前查看文档", "Current document")}
          value={selectedDoc}
          options={docs.map(d => ({ value: d.id, label: d.title, icon: "page" as const }))}
          onChange={setSelectedDoc}
        />
      </label>

      {addingRel && <form className="xt-box st-stack" onSubmit={e => { e.preventDefault(); createRelation(); }}>
        <div className="xt-pair">
          <label>{t("关联类型", "Relation type")}
            <SelectMenu
              ariaLabel={t("关联类型", "Relation type")}
              value={relType}
              options={RELATION_TYPES.map(([val, zh, en]) => ({ value: val, label: t(zh, en), icon: "link" as const }))}
              onChange={setRelType}
            />
          </label>
          <label>{t("目标站内文档（可选）", "Target document (optional)")}
            <SelectMenu
              ariaLabel={t("目标站内文档", "Target document")}
              value={targetDoc}
              options={[
                { value: "", label: t("选择目标文档…", "Select target document…") },
                ...docs.filter(d => d.id !== selectedDoc).map(d => ({ value: d.id, label: d.title, icon: "page" as const })),
              ]}
              onChange={setTargetDoc}
            />
          </label>
        </div>
        <label>{t("或输入外部链接 / 自定义 URI", "Or external URL / URI")}
          <input className="st-field" value={targetUri} onChange={e => setTargetUri(e.target.value)}
            placeholder="https://... 或 xingyu://doc/..." />
        </label>
        <div className="st-row">
          <button type="submit" className="st-btn st-primary" disabled={action.busy || (!targetDoc && !targetUri.trim())}>
            {t("确认建立关联", "Save relation")}
          </button>
        </div>
      </form>}
      {action.feedback}

      {relLoading ? <p className="st-muted">{t("正在读取关联…", "Loading relations…")}</p> :
        !relations.length ? <p className="st-muted">{t("这篇文档还没有建立关联。", "No relations linked to this document yet.")}</p> :
        relations.map(rel => <div className="xt-line" key={rel.id}>
          <div>
            <div className="rm-tags">
              <span className="rm-tag rm-tag-sea">{rel.relation_type}</span>
              <strong>{rel.target_document_id ? docTitle(rel.target_document_id) : rel.target_uri}</strong>
            </div>
            <p className="st-muted">{rel.target_uri} · {rel.relation_status}</p>
          </div>
          {rel.target_document_id && <a className="st-btn" href={studioUrl("editor", demo, { doc: rel.target_document_id })} data-route-transition="none">
            {t("打开文档", "Open")}
          </a>}
        </div>)}
    </section>}

    {tab === "misses" && <section className="st-panel st-stack">
      <h2 className="st-title">{t("检索未命中热点", "Top search misses")}</h2>
      <p className="st-muted">{t("当团队或 AI 助手在知识库里反复搜索却找不到答案时，这些高频缺口会汇总在这里。", "Repeated zero-hit queries from teammates and AI agents surface here so you can fill knowledge gaps.")}</p>
      {!misses.length ? <p className="st-muted">{t("暂无检索盲区记录。", "No search misses recorded.")}</p> :
        misses.map(miss => <div className="xt-line" key={miss.query_text}>
          <div>
            <strong>{miss.query_text}</strong>
            <p className="st-muted">{t("未命中 ", "Missed ")}{miss.miss_count}{t(" 次", " times")}</p>
          </div>
          <a className="st-btn st-primary" href={studioUrl("editor", demo)} data-route-transition="none">
            <Icon name="plus" size={15} />{t("新建文档补齐", "Draft doc")}
          </a>
        </div>)}
    </section>}
  </div>;
}
