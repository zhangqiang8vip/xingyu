import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { EngineError, request, type StudioProps } from "../studio-kit";
import { SelectMenu } from "../ui-kit";
import type { Locale } from "../chrome";

export type SectionProps = Pick<StudioProps, "demo" | "user" | "locale">;

const previewKey = (path: string) => "xingyu:studio:demo:community:" + path;

export function readSample<T>(path: string) {
  const value = localStorage.getItem(previewKey(path));
  return value ? JSON.parse(value) as T : undefined;
}

export function writeSample<T>(path: string, value: T) {
  localStorage.setItem(previewKey(path), JSON.stringify(value));
}

/** 演示数据独立保存在浏览器中。切换组织或空间时，旧响应不能覆盖新记录。 */
export function useResource<T>({ locale: { t }, demo }: SectionProps, path: string, sample: T, allowNewPage = false) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; data?: T; error?: string }>();
  const key = (demo ? "preview:" : "live:") + path + ":" + revision;
  const refresh = useCallback(() => setRevision(rev => rev + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const read = demo ? Promise.resolve().then(() => readSample<T>(path)) :
      request<T>(path, { signal: controller.signal });
    read.then(data => {
      if (!controller.signal.aborted) setSnapshot({ key, data });
    }, error => {
      if (controller.signal.aborted) return;
      if (allowNewPage && error instanceof EngineError && error.status === 404) setSnapshot({ key });
      else setSnapshot({ key, error: String(error.message || error) });
    });
    return () => controller.abort();
  }, [path, demo, key, allowNewPage]);
  const loaded = snapshot?.key === key && !snapshot.error;
  const data = loaded ? snapshot.data ?? (demo ? sample : undefined) : undefined;
  const status = !loaded && (snapshot?.key === key && snapshot.error
    ? <div className="cm-error" role="alert">{snapshot.error}<button type="button" className="cm-action" onClick={refresh}>{t("重试", "Retry")}</button></div>
    : <p className="cm-loading" role="status">{t("正在读取…", "Loading…")}</p>);
  const updatePreview = useCallback((next: T) => {
    if (!demo) throw new Error("Preview data only");
    writeSample(path, next);
    setSnapshot({ key, data: next });
  }, [demo, path, key]);
  return { data, status, refresh, updatePreview };
}

/** 提交后展示反馈，并防止同一次操作被重复执行。 */
export function useAction({ t }: Locale) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const run = useCallback(async (action: () => Promise<void>, success?: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
      if (success) setNotice({ error: false, text: success });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : t("操作失败，请重试。", "Please try again.") });
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }, [t]);
  const feedback = notice && <p className={notice.error ? "cm-error" : "cm-success"} role={notice.error ? "alert" : "status"}>{notice.text}</p>;
  return { run, busy, feedback };
}

export function Tabs<T extends string>({ items, value, choose }: {
  items: Record<T, string>; value: T; choose: (next: T) => void;
}) {
  return <div className="cm-tabs">
    {(Object.keys(items) as T[]).map(key => <button key={key} type="button" aria-pressed={value === key} onClick={() => choose(key)}>
      {items[key]}
    </button>)}
  </div>;
}

export function Label({ title, children }: { title: string; children: ReactNode }) {
  return <label className="cm-label">{title}{children}</label>;
}

export function Line({ title, children }: { title: string; children: ReactNode }) {
  return <div className="cm-line"><span>{title}</span><div>{children}</div></div>;
}

export function roleNames({ t }: Locale): Record<string, string> {
  return {
    owner: t("所有者", "Owner"), admin: t("管理员", "Admin"), editor: t("编辑者", "Editor"),
    publisher: t("发布者", "Publisher"), viewer: t("读者", "Viewer"), commenter: t("评论者", "Commenter"),
    member: t("成员", "Member"),
  };
}

export function Picker({ name, value, options, onChange, disabled, label, variant = "default" }: {
  name?: string; value?: string; options: Record<string, string>; onChange?: (next: string) => void;
  disabled?: boolean; label?: string; variant?: "default" | "compact";
}) {
  const items = Object.entries(options).map(([id, title]) => ({ value: id, label: title }));
  return <SelectMenu ariaLabel={label} name={name} disabled={disabled} value={value} options={items} onChange={onChange} variant={variant} />;
}
