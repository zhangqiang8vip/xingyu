import { useState } from "react";
import { request, studioUrl, type StudioProps } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
import { Icon } from "../icons";
import { writingApi } from "../writing/api";
import { readDemo } from "../writing/demo";
import { useAction, Status, useSpaces } from "./shared";

type ImportJob = { status: string; imported_docs: number; error_message?: string };

export function Transfer({ demo, locale: { lang, t }, user }: StudioProps) {
  const spaces = useSpaces(demo, lang);
  const [space, setSpace] = useState("");
  const [type, setType] = useState("markdown");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File>();
  const [target, setTarget] = useState("");
  const action = useAction();
  const exporting = useAction();

  function ingest() {
    if (!space) return;
    const destination = spaces.items.find(s => s.id === space);
    if (!destination || !window.confirm(t("将内容导入以下空间？", "Import into this space?") + "\n" + destination.name)) return;
    setTarget("");
    void action.run(async () => {
      if (type === "markdown" && file) {
        const text = await file.text();
        const created = await writingApi(demo, lang).save({
          space_id: space, title: file.name.replace(/\.(md|markdown|txt)$/i, "") || file.name,
          content_markdown: text, summary: "", tags: [],
        });
        setTarget(studioUrl("editor", demo, { doc: created.id, space }));
      } else if (demo) {
        throw new Error(t("网页与 ZIP 导入需要登录。", "Sign in to import websites or ZIP files."));
      } else if (type === "url") {
        const { job, document } = await request<{ job: ImportJob; document: { id: string } }>("/api/v1/ingest/url", {
          method: "POST", body: JSON.stringify({ space_id: space, url }),
        });
        if (job.status !== "completed") throw new Error(job.error_message || job.status);
        setTarget(studioUrl("editor", false, { doc: document.id, space }));
      } else if (file && type === "zip") {
        if (file.size > 50 * 1024 * 1024) throw new Error(t("ZIP 文件不能大于 50 MiB。", "ZIP files must be at most 50 MiB."));
        const job = await request<ImportJob>("/api/v1/ingest/obsidian?space_id=" + encodeURIComponent(space), {
          method: "POST", body: file, headers: { "Content-Type": "application/zip" },
        });
        if (job.status !== "completed") throw new Error(job.error_message || job.status);
        setTarget(studioUrl("library", false, { space }));
        return t("已导入 " + job.imported_docs + " 篇文档。", "Imported " + job.imported_docs + " documents.");
      } else return;
      return t("文档已导入。", "Document imported.");
    });
  }

  function download() {
    if (!window.confirm(t("将全部文档下载至这台设备？请妥善保管私密内容。", "Download all documents to this device? Keep private content secure."))) return;
    void exporting.run(async () => {
      let data: Blob;
      if (demo) {
        const md = readDemo(lang).documents.map(doc => "# " + doc.title + "\n\n" + doc.content_markdown).join("\n\n---\n\n");
        data = new Blob([md], { type: "text/markdown" });
      } else {
        const response = await fetch("/api/engine/api/v1/export", { method: "POST", credentials: "same-origin", cache: "no-store" });
        if (!response.ok || !response.headers.get("Content-Type")?.includes("application/zip")) {
          throw new Error(t("导出失败", "Export failed") + " (" + response.status + ")");
        }
        data = await response.blob();
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(data);
      link.download = demo ? "xingyu-notes.md" : "xingyu-portable-export.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    });
  }

  return <div className="st-stack">
    <form className="st-panel st-stack" onSubmit={event => { event.preventDefault(); ingest(); }}>
      <h2 className="st-title">{t("导入到知识空间", "Import into a space")}</h2>
      <div className="xt-pair">
        <label>{t("内容来源", "Source")}
          <SelectMenu
            ariaLabel={t("内容来源", "Source")}
            value={type}
            disabled={action.busy}
            options={[
              { value: "markdown", label: "Markdown / TXT", icon: "page" as const },
              { value: "url", label: t("剪藏网页", "Clip a web page"), icon: "globe" as const, disabled: demo },
              { value: "zip", label: "Obsidian ZIP", icon: "folder" as const, disabled: demo },
            ]}
            onChange={next => { setType(next); setFile(undefined); setTarget(""); }}
          />
        </label>
        <label>{t("目标空间", "Destination")}
          <SelectMenu
            ariaLabel={t("目标空间", "Destination")}
            disabled={action.busy}
            value={space}
            options={[
              { value: "", label: t("选择空间…", "Select a space…") },
              ...spaces.items.map(option => ({ value: option.id, label: option.name, icon: "layers" as const })),
            ]}
            onChange={setSpace}
          />
        </label>
      </div>
      <Status list={spaces} t={t} empty={t("请先创建知识空间。", "Create a space first.")} />
      {type === "url" ? (
        <input className="st-field" type="url" placeholder="https://" aria-label={t("网页地址", "Website URL")} value={url} onChange={e => setUrl(e.target.value)} required />
      ) : (
        <label className="xt-drop" style={{ cursor: "pointer" }}>
          <input
            hidden
            key={type}
            type="file"
            accept={type === "zip" ? ".zip" : ".md,.txt,.markdown"}
            aria-label={t("选择文件", "Choose file")}
            onChange={e => setFile(e.target.files?.[0])}
          />
          <Icon name={file ? "check" : "folder"} size={22} />
          <strong>{file ? file.name : t("点击选择本地文件导入", "Click to select a local file")}</strong>
          <span>{file ? `${(file.size / 1024).toFixed(1)} KB` : (type === "zip" ? "Obsidian Vault (.zip)" : "Markdown / TXT (.md, .markdown, .txt)")}</span>
        </label>
      )}
      <button type="submit" className="st-btn st-primary" disabled={!space || action.busy || (type === "url" ? !url.trim() : !file)}>
        {action.busy ? t("正在导入…", "Importing…") : t("导入", "Import")}
      </button>
      {action.feedback}
      {target && <a className="xt-link" href={target} data-route-transition="none">{t("查看导入内容", "Open import")} ↗</a>}
    </form>
    {user.role === "admin" && <section className="st-panel st-stack">
      <h2 className="st-title">{t("导出文档", "Export documents")}</h2>
      <p className="st-muted">{demo ? t("将工作区文档导出为合并的 Markdown 归档文件。", "Export workspace documents as a combined Markdown archive.")
        : t("将站点当前文档打包为 ZIP。仅包含 Markdown 内容，不含素材或历史版本。", "Download current site documents as a ZIP of Markdown files. Media and revisions are excluded.")}</p>
      <button className="st-btn" disabled={exporting.busy} onClick={download}>{exporting.busy ? t("导出中…", "Preparing…") : t("下载全部文档", "Download all documents")}</button>
      {exporting.feedback}
    </section>}
  </div>;
}
