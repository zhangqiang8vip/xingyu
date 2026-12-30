import { useCallback, useMemo, useState } from "react";
import { Icon } from "./icons";
import { request, studioUrl, type StudioProps } from "./studio-kit";
import { SelectMenu } from "./ui-kit";
import { writingApi } from "./writing/api";
import { Pending, useRead, useTask } from "./writing/common";

type Template = { id?:string; title:string; description:string; content_markdown:string; variables?:string[] };
const key = "xingyu-demo-templates";

function localTemplates(): Template[] {
  return JSON.parse(localStorage.getItem(key) ?? "[]") as Template[];
}

export default function Templates({ demo, user, locale: { lang,t } }: StudioProps) {
  const api = useMemo(() => writingApi(demo,lang),[demo,lang]);
  const data = useRead(useCallback(async () => demo ? localTemplates() :
    (await request<{templates:Template[] | null}>("/api/v1/templates")).templates ?? [],[demo]));
  const spaces = useRead(useCallback(() => api.spaces(),[api]));
  const formats: Template[] = [
    {title:t("日常随笔","Daily journal"),description:t("为今天留下一段文字。","Capture a moment from your day."),
      content_markdown: t("{{date}}\n\n## 今天的片段\n\n\n\n## 想记住的一件事\n\n", "{{date}}\n\n## A moment from today\n\n\n\n## Something to remember\n\n")},
    {title:t("读书笔记","Reading notes"),description:t("整理摘录与自己的思考。","Connect a passage to your own ideas."),
      content_markdown:t("**书名**\n\n**作者**\n\n## 摘录\n\n> \n\n## 我的理解\n\n", "**Title**\n\n**Author**\n\n## Passage\n\n> \n\n## My thoughts\n\n")},
    {title:t("项目复盘","Project review"),description:t("梳理目标、结果和下一步。","Look back at outcomes and plan ahead."),
      content_markdown:t("## 目标与结果\n\n\n\n## 关键决策\n\n\n\n## 下一步\n\n- [ ] ", "## Goals and outcomes\n\n\n\n## Key decisions\n\n\n\n## Next steps\n\n- [ ] ")},
    ...(data.data ?? []),
  ];
  const action = useTask(t);
  const [selected,setSelected] = useState(() => {
    const pick = new URLSearchParams(location.search).get("pick");
    return pick && /^[012]$/.test(pick) ? Number(pick) : -1;
  });
  const creating = selected === -2;
  const template = formats[selected];
  const [title,setTitle] = useState("");
  const [spaceId,setSpace] = useState("");
  const [content,setContent] = useState("");
  const [values,setValues] = useState<Record<string,string>>({});
  const space = spaces.data?.find(s => s.id === spaceId) ?? spaces.data?.[0];
  const variables = template?.variables ?? [];
  function choose(i: number) {
    setSelected(i); setTitle(""); setValues({}); setContent(""); action.clear();
  }
  async function apply() {
    if (!space) return;
    const name = title.trim() || template?.title;
    if (creating) {
      const next = { title:name, content_markdown:content, description:"", slug:"note-" + crypto.randomUUID(),
        variables:[...new Set(Array.from(content.matchAll(/\{\{([\w-]+)\}\}/g), m => m[1]))],
        scope_type:"workspace", scope_id:space.workspace_id };
      if (demo) localStorage.setItem(key,JSON.stringify([...localTemplates(),next]));
      else await request("/api/v1/templates",{method:"POST",body: JSON.stringify(next)});
      choose(-1);
      data.retry();
      return;
    }
    const vars = { date:new Date().toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US"),author_name:user.name,...values };
    const text = Object.entries(vars).reduce((str,[name,value]) => str.replaceAll("{{"+name+"}}", () => value),template.content_markdown);
    const doc = template.id && !demo ? await request<{id:string}>("/api/v1/templates/"+encodeURIComponent(template.id)+"/instantiate", {
      method:"POST", body:JSON.stringify({space_id:space.id,title:name,slug:"note-"+crypto.randomUUID(),values:vars}),
    }) : await api.save({ space_id:space.id,title:name,content_markdown:text,tags:[],summary:"" });
    location.assign(studioUrl("editor",demo,{doc:doc.id,space:space.id}));
  }
  return <section className="st-stack">
    <div className="st-home-title">
      <div>
        <h1 className="st-title">{t("写作模板","Writing templates")}</h1>
        <p className="st-muted" style={{ marginTop: 3 }}>{t("选择结构化框架快速起草文章，或沉淀含动态变量的工作区专属模板。", "Start drafts from structured blueprints or save custom workspace templates with dynamic variables.")}</p>
      </div>
      <button className="st-btn st-primary" disabled={action.busy} onClick={() => choose(-2)}><Icon name="plus" size={16}/>{t("新建模板","New template")}</button>
    </div>
    {selected === -1 ? <>
      <div className="st-template-grid">{formats.map((item,i) =>
        <button type="button" key={i} className="st-panel" onClick={() => choose(i)}>
          <img src={"/images/islands/" + ["notebook","forest","window","trail","town","typewriter"][i%6] + ".webp"} alt="" />
          <strong>{item.title}<Icon name="arrow" size={16}/></strong>
          <span className="st-muted">{item.description || t("自定义模板","Custom template")}</span>
        </button>)}</div>
      {!data.data && <Pending state={data} t={t}/>}
    </> : <form className="st-panel st-stack" onSubmit={e => { e.preventDefault(); void action.run(apply); }}>
      <div className="st-home-title"><h2 className="st-title">{creating ? t("保存为工作区模板","Save a workspace template") : template?.title}</h2>
        <button type="button" className="is-icon" disabled={action.busy} onClick={() => choose(-1)} aria-label={t("返回","Back")}><Icon name="close" /></button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.8fr) minmax(200px, 1fr)", gap: 14 }}>
        <label>{creating ? t("模板名称","Template name") : t("文档标题","Document title")}
          <input required={creating} className="st-field" value={title} placeholder={template?.title} onChange={e => setTitle(e.target.value)}/></label>
        <label>{t("所在空间","Space")}
          <SelectMenu
            ariaLabel={t("所在空间","Space")}
            value={space?.id ?? ""}
            options={(spaces.data ?? []).map(s => ({ value: s.id, label: s.name, icon: "layers" as const }))}
            onChange={setSpace}
          />
        </label>
      </div>
      {!spaces.data && <Pending state={spaces} t={t}/>}
      {!space && spaces.data && <p>{t("请先加入空间。","Join a space first.")}</p>}
      {creating ? <label>{t("Markdown 内容，可用 {{date}} 或 {{author_name}}","Markdown with optional {{date}} or {{author_name}}")}
        <textarea required rows={10} className="st-field" value={content} onChange={e => setContent(e.target.value)} /></label>
        : <><pre className="st-template-preview">{template?.content_markdown}</pre>
          {variables.filter(v=>v!=="date" && v!=="author_name").map(v=><label key={v}>{v}
            <input className="st-field" required value={values[v] ?? ""} onChange={e => setValues({...values,[v]:e.target.value})}/></label>)}</>}
      {action.error && <p role="alert">{action.error}</p>}
      <div className="st-row">
        <button className="st-btn st-primary" disabled={action.busy || !space || (creating && (!content.trim() || !title.trim()))}>
          {creating ? t("保存模板","Save template") : t("创建并编辑","Create and edit")}<Icon name="arrow" size={16}/></button>
        <button type="button" className="st-btn" disabled={action.busy} onClick={() => choose(-1)}>{t("返回模板列表", "Back to templates")}</button>
      </div>
    </form>}
  </section>;
}
