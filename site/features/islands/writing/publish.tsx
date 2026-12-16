import { useCallback, useState } from "react";
import { Icon } from "../icons";
import { studioUrl } from "../studio-kit";
import type { Draft, Post, Site } from "./demo";
import type { Writer } from "./api";
import { formatTime, Modal, Pending, useRead, useTask } from "./common";

function blogPath(demo: boolean, site: Site) {
  return demo ? "/studio/blog?demo=1" : "/blog/" + encodeURIComponent(site.handle);
}

function SiteSelect({ sites, select, selected, api }: {
  sites: Site[]; select: (id: string) => void; selected: Site; api: Writer;
}) {
  return <select className="st-field" aria-label={api.t("发布站点", "Blog")} value={selected.id} onChange={e => select(e.target.value)}>
    {sites.map(item => <option key={item.id} value={item.id}>{item.title} · @{item.handle}</option>)}
  </select>;
}

function PublishedList({ api, site }: { api: Writer; site: Site }) {
  const { t, demo, posts: getPosts } = api;
  const state = useRead(useCallback(() => getPosts(site), [getPosts, site]));
  const task = useTask(t);
  const [target, setTarget] = useState<Post>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  if (!state.data) return <Pending state={state} t={t} />;
  const posts = state.data;
  const matches = posts.filter(post => [post.title, post.slug].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="st-panel">
    <div className="wr-between wr-wrap">
      <div className="wr-name"><h2>{t("公开文章", "Public posts")}</h2><small>{posts.length}</small></div>
      <label className="wr-search"><Icon name="search" size={17}/><input type="search" placeholder={t("搜索标题或地址", "Search posts")}
        aria-label={t("搜索公开文章", "Search public posts")} value={query} onChange={e => setQuery(e.target.value)}/></label>
    </div>
    {!demo && posts.length >= 20 && <p className="wr-desc">{t("当前显示最近发布的 20 篇文章。", "Showing the 20 most recent public posts.")}</p>}
    {message && <p role="status" className="wr-info">{message}</p>}
    {!matches.length && <div className="wr-empty">{query ? t("没有匹配的文章。", "No matching posts.") : t("保存文档后，从编辑器中选择发布。", "Save a document, then publish from the editor.")}</div>}
    <div className="wr-rows">{matches.map(post => <article key={post.logical_publication_id} className="wr-post">
      <div>
        <h3>{post.title}</h3>
        <small>{formatTime(post.published_at, api)} · /{post.slug}</small>
      </div>
      <div className="wr-actions">
        <a className="st-btn" href={blogPath(demo, site) + "#read/" + encodeURIComponent(post.slug)}
          target="_blank" rel="noreferrer">{t("查看", "Read")}<Icon name="external" size={14}/></a>
        <a className="st-btn" href={studioUrl("editor", demo, { doc: post.source_document_id })} data-route-transition="none">{t("编辑", "Edit")}</a>
        <button className="st-btn wr-danger" onClick={() => { task.clear(); setTarget(post); }}>{t("撤回", "Retract")}</button>
      </div>
    </article>)}</div>
    {target && <Modal title={t("撤回这篇文章？", "Retract this post?")} t={t} close={() => setTarget(undefined)} busy={task.busy}>
      <div className="st-stack">
        <strong>{target.title}</strong>
        <p>{t("读者将无法继续访问公开链接。空间中的源文档保留。", "The public link will stop working. Your workspace document stays intact.")}</p>
        {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
        <button className="st-btn wr-danger" disabled={task.busy} onClick={() => void task.run(async () => {
          await api.retract(target.logical_publication_id);
          state.setData(posts.filter(post => post.logical_publication_id !== target.logical_publication_id));
          setTarget(undefined);
          setMessage(t("已撤回", "Retracted") + " · " + target.title);
        })}>{t("确认撤回", "Confirm retraction")}</button>
      </div>
    </Modal>}
  </section>;
}

export function Publishing({ api, siteId }: { api: Writer; siteId: string }) {
  const { demo, t } = api;
  const state = useRead(api.sites);
  const [selected, setSelected] = useState(siteId);
  if (!state.data) return <Pending state={state} t={t} />;
  const site = state.data.find(s => s.id === selected) ?? state.data[0];
  if (!site) return <div className="st-panel wr-empty">{t("没有可用的发布站点，请联系管理员。", "No active blogs. Contact your administrator.")}</div>;
  return <div className="st-stack">
    <div className="wr-between wr-wrap">
      <h2 className="st-title">{t("博客发布", "Publishing")}</h2>
      <div className="wr-actions">
        <SiteSelect sites={state.data} selected={site} api={api} select={setSelected}/>
        <a className="st-btn" href={blogPath(demo, site)} target="_blank" rel="noreferrer">{t("访问博客", "Open blog")}<Icon name="external" size={16}/></a>
        <a className="st-btn st-primary" href={studioUrl("library", demo)} data-route-transition="none"><Icon name="layers" size={16}/>{t("选择文档", "Choose draft")}</a>
      </div>
    </div>
    <PublishedList key={site.id} api={api} site={site}/>
  </div>;
}

function PublishForm({ api, doc, site, submit, busy }: {
  api: Writer; doc: Draft; site: Site; submit: (slug: string) => void; busy: boolean;
}) {
  const { demo, t, posts } = api;
  const state = useRead(useCallback(() => posts(site), [posts, site]));
  const [slug, setSlug] = useState<string>();
  if (!state.data) return <Pending state={state} t={t} />;
  const prior = state.data.find(p => p.source_document_id === doc.id);
  const path = slug ?? prior?.slug ?? doc.slug;
  const valid = !!path.trim() && path.trim() === path && !/^\.{1,2}$|[/\\]/.test(path);
  return <form className="st-stack" onSubmit={e => { e.preventDefault(); if (valid) submit(path); }}>
    <label>{t("文章地址", "Post slug")}
      <input className="st-field" value={path} onChange={e => setSlug(e.target.value)} required disabled={busy}/>
    </label>
    {!valid && <p className="wr-alert">{t("请输入单段文章地址，不含斜杠和首尾空格。", "Use one path segment without surrounding spaces.")}</p>}
    {prior && <p className="wr-desc">{t("发布将更新现有文章。", "Publishing will replace the current post.")}</p>}
    {prior && prior.slug !== path && <p className="wr-alert">{t("更改地址可能使旧链接失效。", "Changing the address may break existing links.")}</p>}
    <p>{demo ? t("仅保存到此浏览器的示例博客。", "Saved only in this browser’s sample blog.") : t("确认后，任何人都能阅读文章、摘要和标签。", "This post, its summary and tags will be public.")}</p>
    <button className="st-btn st-primary" type="submit" disabled={busy || !valid}>{t("确认发布", "Confirm publication")}</button>
  </form>;
}

export function PublishDialog({ api, doc, close }: { api: Writer; doc: Draft; close: () => void }) {
  const { t, demo } = api;
  const state = useRead(api.sites);
  const task = useTask(t);
  const [selected, setSelected] = useState("");
  const [published, setPublished] = useState<Post>();
  const site = state.data?.find(s => s.id === selected) ?? state.data?.[0];
  return <Modal title={published ? t("已发布", "Published") : t("发布到博客", "Publish to blog")} t={t} busy={task.busy} close={close}>
    {!state.data ? <Pending state={state} t={t} /> : !site ? <p>{t("暂时没有可用的发布站点。", "No active blogs available.")}</p> :
      <div className="st-stack">
        <strong>{doc.title} · v{doc.head_version}</strong>
        {published ? <>
          <a className="st-btn" target="_blank" rel="noreferrer" href={blogPath(demo, site) + "#read/" + encodeURIComponent(published.slug)}>{t("打开文章", "View post")}</a>
          <a className="st-btn st-primary" data-route-transition="none" href={studioUrl("publish", demo, { site: site.id })}>{t("查看已发布文章", "Manage published posts")}</a>
        </> : <>
          <fieldset disabled={task.busy}><SiteSelect sites={state.data} api={api} selected={site} select={id => { task.clear(); setSelected(id); }}/></fieldset>
          <PublishForm key={site.id} doc={doc} api={api} site={site} busy={task.busy}
            submit={slug => void task.run(async () => setPublished(await api.publish(doc, site, slug)))}/>
        </>}
        {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
      </div>}
  </Modal>;
}
