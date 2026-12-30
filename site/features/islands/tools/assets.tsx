import { useEffect, useRef, useState } from "react";
import { request, type StudioProps } from "../studio-kit";
import { Icon } from "../icons";
import { Copy, formatDate, Status, Tabs, useAction, useList } from "./shared";
import { Transfer } from "./transfer";

type FileRecord = { id: string; filename: string; mime_type: string; size_bytes: number; created_at: string; localUrl?: string };
type UploadRecord = Omit<FileRecord, "filename"> & { original_filename: string; lifecycle_state: string };
const samples: FileRecord[] = [
  ["notebook", 88172], ["stars", 79380], ["trail", 116458], ["town", 100512], ["window", 72776], ["typewriter", 77642],
].map(([name, bytes]) => ({
  id: String(name), filename: name + ".webp", mime_type: "image/webp", size_bytes: Number(bytes),
  created_at: "2026-12-11", localUrl: "/images/islands/" + name + ".webp",
}));
const source = (item: FileRecord) => item.localUrl ?? "/api/engine/api/v1/blobs/" + encodeURIComponent(item.id);
const image = (item: FileRecord) => /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i.test(item.mime_type);

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
}

/** 上传会话成功且文件完成落库后才把它加入素材列表。 */
async function upload(file: File): Promise<FileRecord> {
  const session = await request<{ id: string }>("/api/v1/blobs/upload-sessions", {
    method: "POST", body: JSON.stringify({ filename: file.name }),
  });
  const record = await request<UploadRecord>("/api/v1/blobs/" + encodeURIComponent(session.id) + "/content", {
    method: "PUT", body: file, headers: { "Content-Type": "application/octet-stream" },
  });
  if (record.lifecycle_state !== "finalized") throw new Error("Upload incomplete");
  return { ...record, filename: record.original_filename };
}

function Preview({ item, close, locale, demo }: Pick<StudioProps, "locale" | "demo"> & { item: FileRecord; close: () => void }) {
  const { t } = locale;
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const url = source(item);
  return <dialog ref={modal} className="xt-modal" aria-label={item.filename} onCancel={close} onClick={event => {
    if (event.target === event.currentTarget) close();
  }}>
    <div className="st-panel st-stack">
      <div className="xt-between"><strong>{item.filename}</strong>
        <button className="is-icon" aria-label={t("关闭", "Close")} onClick={close}><Icon name="close" /></button>
      </div>
      {image(item) && <img src={url} alt={item.filename} />}
      {item.mime_type.startsWith("audio/") && <audio controls src={url} />}
      {item.mime_type.startsWith("video/") && <video controls src={url} />}
      <p className="st-muted">{item.mime_type} · {fileSize(item.size_bytes)} · {formatDate(item.created_at, locale)}</p>
      {!demo && <p className="st-muted">{t("链接需要登录并拥有访问权限。", "Signed-in access is required for this link.")}</p>}
      <div className="st-row">
        <a className="st-btn st-primary" href={url} download={item.filename}>{t("下载文件", "Download")}</a>
        {!item.localUrl?.startsWith("blob:") && <Copy t={t} value={window.location.origin + url} />}
      </div>
    </div>
  </dialog>;
}

export function Assets(props: StudioProps) {
  const { demo, locale, user } = props;
  const { t } = locale;
  const [tab, select] = useState<"files" | "transfer">("files");
  const [filter, setFilter] = useState("");
  const [drag, setDrag] = useState(false);
  const [active, inspect] = useState<FileRecord>();
  const action = useAction();
  const files = useList<FileRecord>(demo, "blobs", "blobs", samples);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef(new Set<string>());
  const [progress, setProgress] = useState("");
  const matches = files.items.filter(item => item.filename.toLowerCase().includes(filter.trim().toLowerCase()));

  useEffect(() => {
    const openUrls = urls.current;
    return () => openUrls.forEach(value => URL.revokeObjectURL(value));
  }, []);

  function add(list: FileList | null) {
    if (!list?.length || files.loading || action.busy) return;
    const chosen = Array.from(list);
    setFilter("");
    void action.run(async () => {
      try {
        for (const [index, file] of chosen.entries()) {
          setProgress((index + 1) + " / " + chosen.length + " · " + file.name);
          const item = demo ? {
            id: crypto.randomUUID(), localUrl: URL.createObjectURL(file), filename: file.name, size_bytes: file.size,
            mime_type: file.type || "application/octet-stream", created_at: new Date().toISOString(),
          } : await upload(file);
          if (item.localUrl) urls.current.add(item.localUrl);
          files.setItems(previous => [item, ...previous]);
        }
        return demo ? t("已添加到本页，刷新后清除。", "Added locally until refresh.") : t("文件已上传。", "Upload complete.");
      } finally { setProgress(""); }
    });
  }

  function remove(item: FileRecord) {
    if (!window.confirm(t("永久删除这份素材？已有的引用链接可能失效。", "Delete this asset permanently? Existing links may stop working.") + "\n" + item.filename)) return;
    void action.run(async () => {
      if (!demo) await request("/api/v1/blobs/" + encodeURIComponent(item.id), { method: "DELETE" });
      if (item.localUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(item.localUrl);
        urls.current.delete(item.localUrl);
      }
      files.setItems(previous => previous.filter(file => file.id !== item.id));
    });
  }

  return <div className="st-stack">
    <Tabs active={tab} select={select} disabled={action.busy} labels={{ files: t("全部素材", "Media library"), transfer: t("导入与导出", "Import & export") }} />
    {tab === "transfer" ? <Transfer {...props} /> : <section className="st-panel st-stack">
      <input type="file" hidden multiple ref={input} onChange={e => { add(e.target.files); e.target.value = ""; }} />
      <button type="button" className="xt-drop" data-drag={drag} disabled={action.busy || files.loading} onClick={() => input.current?.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
        <span className="xt-drop-ic" aria-hidden="true"><Icon name="plus" size={20} /></span>
        <strong>{progress || t("拖放或选择文件", "Drop files or browse")}</strong>
        <span>{t("支持多选图片、音视频或附件，拖入即可上传", "Drop images, audio, video, or attachments to upload")}</span>
      </button>
      {action.feedback}
      <div className="xt-between">
        <h2 className="st-title">{t("最近上传", "Recent uploads")} <small>{matches.length}</small></h2>
        <input type="search" className="st-field" aria-label={t("搜索素材", "Find assets")} placeholder={t("按文件名搜索", "Search filenames")} value={filter} onChange={e => setFilter(e.target.value)} />
      </div>
      <Status list={files} t={t} empty={t("暂无素材。", "No assets yet.")} />
      {!!files.items.length && !matches.length && <p className="st-muted">{t("未找到匹配的文件。", "No matching files.")}</p>}
      <div className="xt-files">
        {matches.map(item => <div className="xt-file" key={item.id}>
          <button type="button" onClick={() => inspect(item)}>
            <div>{image(item) ? <img src={source(item)} loading="lazy" alt="" /> : <Icon name="layers" size={30} />}</div>
            <strong>{item.filename}</strong>
            <small>{fileSize(item.size_bytes)}</small>
          </button>
          {user.role === "admin" && <button className="is-icon" type="button" disabled={action.busy}
            aria-label={t("删除 ", "Delete ") + item.filename} title={t("删除素材", "Delete asset")} onClick={() => remove(item)}>
            <Icon name="close" size={15} />
          </button>}
        </div>)}
      </div>
      {active && <Preview item={active} close={() => inspect(undefined)} locale={locale} demo={demo} />}
    </section>}
  </div>;
}
