import { useCallback, useState } from "react";
import { Icon } from "../icons";
import type { Writer } from "./api";
import type { Draft, Revision } from "./demo";
import { formatTime, Modal, Pending, useRead, useTask } from "./common";

export function HistoryDialog({ api, doc, close, accept }: {
  api: Writer; doc: Draft; close: () => void; accept: (doc: Draft) => void;
}) {
  const { t, revisions } = api;
  const entries = useRead(useCallback(() => revisions(doc.id), [revisions, doc.id]));
  const task = useTask(t);
  const [target, select] = useState<Revision>();
  return <Modal title={t("版本历史", "Version history")} busy={task.busy} close={close} t={t}>
    {target ? <div className="st-stack">
      <strong>{target.title} · v{target.version}</strong>
      <p>{t("将此版本的正文恢复为一个新版本。标题和已发布的文章不会改变。", "Restore this text as a new revision. The title and published copy will not change.")}</p>
      {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
      <div className="wr-actions">
        <button className="st-btn" disabled={task.busy} onClick={() => select(undefined)}>{t("取消", "Cancel")}</button>
        <button className="st-btn st-primary" disabled={task.busy}
          onClick={() => void task.run(async () => accept(await api.rollback(doc, target)))}>{t("确认恢复", "Confirm restore")}</button>
      </div>
    </div> : !entries.data ? <Pending state={entries} t={t}/> : <>
      {!entries.data.length && <p>{t("还没有可用版本。", "No revisions yet.")}</p>}
      {entries.data.map(item => <div className="wr-post" key={item.version}>
        <div><h3>{item.title} · v{item.version}</h3><small>{formatTime(item.created_at, api)}</small></div>
        {item.version === doc.head_version ? <small>{t("当前版本", "Current")}</small> :
          <button className="st-btn" onClick={() => { task.clear(); select(item); }}>{t("恢复正文", "Restore text")}</button>}
      </div>)}
    </>}
  </Modal>;
}

export function ReviewDialog({ api, doc, close }: { api: Writer; doc: Draft; close: () => void }) {
  const { t, demo, previewLinks } = api;
  const links = useRead(useCallback(() => previewLinks(doc.id), [previewLinks, doc.id]));
  const task = useTask(t);
  const [hours, setHours] = useState(72);
  const [copied, setCopied] = useState("");
  return <Modal title={t("限时审阅链接", "Review links")} busy={task.busy} close={close} t={t}>
    <div className="st-stack">
      <p>{demo ? t("体验模式的链接只在本浏览器内有效。", "Demo links work only in this browser.") :
        t("链接有效期内，持有链接的任何人都可以查看这篇文档的最新版本。", "Anyone with a valid link can read the latest saved version of this document.")}</p>
      <div className="wr-actions">
        <select className="st-field" value={hours} aria-label={t("有效期", "Expiration")} onChange={e => setHours(Number(e.target.value))}>
          {[1, 24, 72, 168].map(value => <option key={value} value={value}>{value}{t(" 小时", value === 1 ? " hour" : " hours")}</option>)}
        </select>
        <button className="st-btn st-primary" disabled={task.busy || !links.data} onClick={() => void task.run(async () => {
          links.setData([await api.preview(doc.id, hours), ...links.data!]);
        })}><Icon name="plus" size={16}/>{t("创建链接", "Create link")}</button>
      </div>
      {task.error && <p role="alert" className="wr-alert">{task.error}</p>}
      {!links.data && <Pending state={links} t={t}/>}
      {links.data?.map(link => {
        const href = "/studio/preview?" + new URLSearchParams({ token: link.token, ...(demo ? {demo:"1"} : {}) });
        return <div className="wr-post" key={link.token}>
          <div><a target="_blank" rel="noreferrer" href={href}>{link.label} ↗</a>
            <small>{t("失效时间", "Expires")} · {formatTime(link.expires_at, api)}</small></div>
          <button disabled={task.busy} className="st-btn" onClick={() => void task.run(async () => {
            await navigator.clipboard.writeText(location.origin + href);
            setCopied(link.token);
          })}>{copied === link.token ? t("已复制", "Copied") : t("复制", "Copy")}</button>
        </div>;
      })}
    </div>
  </Modal>;
}
