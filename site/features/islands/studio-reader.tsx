import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { estimateReadingMinutes } from "@/app/content-utils";
import { Icon } from "./icons";
import { studioUrl, type StudioProps } from "./studio-kit";
import { writingApi } from "./writing/api";
import type { Draft } from "./writing/demo";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

export function StudioReader({ docId, demo, locale, close }: {
  docId: string;
  demo: boolean;
  locale: StudioProps["locale"];
  close: () => void;
}) {
  const { lang, t } = locale;
  const dialog = useRef<HTMLDialogElement>(null);
  const [doc, setDoc] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    writingApi(demo, lang).get(docId).then(
      res => { if (active) setDoc(res); },
      err => { if (active) setError(err instanceof Error ? err.message : String(err)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [docId, demo, lang]);

  return <dialog ref={dialog} className="cmd-reader" aria-label={doc?.title || t("阅读文档", "Read document")}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="cmd-reader-box">
      <header className="cmd-reader-head">
        <div className="cmd-reader-meta">
          <strong>{doc?.title || t("正在打开…", "Opening…")}</strong>
          {doc && <span>v{doc.head_version} · {estimateReadingMinutes(doc.content_markdown)}{t(" 分钟阅读", " min read")}</span>}
        </div>
        <div className="st-row">
          {doc && <a className="st-btn st-primary" href={studioUrl("editor", demo, { doc: doc.id, space: doc.space_id })} data-route-transition="none">
            <Icon name="pen" size={15} />{t("编辑文档", "Edit")}
          </a>}
          <button type="button" className="is-icon" onClick={close} aria-label={t("关闭", "Close")}><Icon name="close" size={20} /></button>
        </div>
      </header>
      <div className="cmd-reader-body">
        {loading && <p className="st-muted" role="status">{t("正在加载正文…", "Loading document…")}</p>}
        {error && <p role="alert">{error}</p>}
        {doc && <article className="markdown-body">
          {!/^#\s/.test(doc.content_markdown.trimStart()) && <h1>{doc.title}</h1>}
          {doc.summary && <p className="st-muted" style={{ marginBottom: 18 }}>{doc.summary}</p>}
          <Suspense fallback={<p className="st-muted">…</p>}>
            <Markdown>{doc.content_markdown}</Markdown>
          </Suspense>
        </article>}
      </div>
    </div>
  </dialog>;
}
