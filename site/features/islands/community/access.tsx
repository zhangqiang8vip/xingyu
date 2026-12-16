import { useState, type FormEvent } from "react";
import { request, studioUrl } from "../studio-kit";
import { readDemo } from "../writing/demo";
import { Icon } from "../icons";
import { Label, Picker, readSample, roleNames, Tabs, useAction, useResource, writeSample, type SectionProps } from "./shared";

type Grant = { id: string; subject_id?: string; subject_type: string; role: string; effect: string };
type Invitation = { space: string; role: string; remaining: number; expires: number };
type Space = { id: string; name: string };
const invitePath = "/api/v1/invitations";

export function SpaceAccess(props: SectionProps) {
  const { locale, demo } = props;
  const { t } = locale;
  const spaces = useResource<{ spaces: Space[] | null }>(props, "/api/v1/spaces", { spaces: demo ? readDemo(locale.lang).spaces : [] });
  const [selected, setSelected] = useState("");
  const [code, setCode] = useState("");
  const [joined, setJoined] = useState("");
  const join = useAction(locale);
  const list = spaces.data?.spaces ?? [];
  const space = list.find(item => item.id === selected) ?? list[0];

  function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.confirm(t("确认使用此邀请码加入协作？", "Use this code to join the workspace?"))) return;
    join.run(async () => {
      const token = code.trim();
      let target: string;
      if (demo) {
        const invitation = readSample<Invitation>(invitePath + "/" + token);
        if (!invitation || invitation.expires < Date.now() || invitation.remaining < 1 || !list.some(item => item.id === invitation.space)) {
          throw new Error(t("邀请码无效或已过期，请核对后重试。", "Invalid or expired invitation code."));
        }
        target = invitation.space;
        writeSample(invitePath + "/" + token, { ...invitation, remaining: invitation.remaining - 1 });
      } else {
        const result = await request<{ resource_id: string }>(invitePath + "/accept", { method: "POST", body: JSON.stringify({ token }) });
        target = result.resource_id;
      }
      spaces.refresh();
      setJoined(target);
      setSelected(target);
      setCode("");
    }, t("已接受邀请。", "Invitation accepted."));
  }

  return <>
    <section className="st-panel st-stack">
      <div className="cm-between">
        <h2 className="st-title">{t("管理空间权限", "Manage access")}</h2>
        {space && <Picker value={space.id} onChange={setSelected} label={t("选择空间", "Select space")} options={Object.fromEntries(list.map(item => [item.id, item.name]))} />}
      </div>
      {spaces.status}
      {space && <Permissions {...props} key={space.id} space={space} />}
      {spaces.data && !space && <a className="cm-action" data-route-transition="none" href={studioUrl("library", demo)}>{t("先创建空间", "Create a space first")} <Icon name="arrow" /></a>}
    </section>
    <form className="st-panel st-stack" onSubmit={accept}>
      <h2 className="st-title">{t("接受邀请", "Accept invitation")}</h2>
      <div className="cm-inline">
        <input className="st-field" aria-label={t("邀请码", "Invitation code")} required value={code} autoComplete="off"
          placeholder={t("粘贴收到的邀请码", "Paste your invitation code")} onChange={event => setCode(event.target.value)} />
        <button className="st-btn" type="submit" disabled={!code.trim() || join.busy}>{t("加入协作", "Join")}</button>
      </div>
      {join.feedback}
      {joined && <a className="cm-action" data-route-transition="none" href={studioUrl("library", demo, { space: joined })}>{t("打开空间", "Open space")}<Icon name="arrow" size={16} /></a>}
    </form>
  </>;
}

function Permissions(props: SectionProps & { space: Space }) {
  const { locale, demo, user, space } = props;
  const { t } = locale;
  const role = roleNames(locale);
  const [adding, setAdding] = useState(false);
  const [mode, setMode] = useState<"invite" | "grant">("invite");
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const path = "/api/v1/spaces/" + encodeURIComponent(space.id) + "/acl";
  const grants = useResource<{ grants: Grant[] | null }>(props, path, {
    grants: [{ id: "owner", subject_id: user.id, subject_type: "user", role: "owner", effect: "allow" }],
  });
  const action = useAction(locale);
  const roles = { viewer: role.viewer, commenter: role.commenter, editor: role.editor, publisher: role.publisher, admin: role.admin };
  const subjects: Record<string, string> = {
    user: t("个人", "Person"), agent: t("智能体", "Agent"),
  };
  const rows = grants.data?.grants ?? [];

  function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const access = String(form.get("role"));
    const grant = { role: access, subject_id: String(form.get("subject_id") ?? "").trim(), subject_type: String(form.get("subject_type")), effect: String(form.get("effect")) };
    const hours = Number(form.get("hours"));
    const uses = Number(form.get("uses"));
    const summary = mode === "invite"
      ? t("生成邀请码", "Create invitation") + " · " + hours + t(" 小时", " hours") + " · " + uses + t(" 次", " uses")
      : (grant.effect === "deny" ? t("拒绝访问", "Deny access") : t("允许访问", "Allow access")) + " · " + grant.subject_id;
    if (!window.confirm(summary + "\n" + space.name + " · " + role[access] + "?")) return;
    action.run(async () => {
      if (mode === "invite") {
        const body = { role: access, resource_type: "space", resource_id: space.id, max_uses: uses, ttl_hours: hours };
        const next = demo ? "inv_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20) :
          (await request<{ token: string }>(invitePath, { method: "POST", body: JSON.stringify(body) })).token;
        if (demo) writeSample(invitePath + "/" + next, { space: space.id, role: access, remaining: uses, expires: Date.now() + 3600000 * hours });
        setToken(next);
        setCopied(false);
      } else if (demo) {
        grants.updatePreview({ grants: [{ ...grant, id: crypto.randomUUID() }, ...rows] });
      } else {
        await request(path, { method: "POST", body: JSON.stringify(grant) });
        grants.refresh();
      }
    }, mode === "grant" ? t("授权记录已添加。", "Rule added.") : undefined);
  }

  return <>
    {grants.status}
    {grants.data && <>
      <div className="cm-between" style={{ paddingTop: 6 }}>
        <p className="cm-hint" style={{ margin: 0 }}>{t("当前空间访问控制列表与协作者角色分配。", "Active access rules and collaborator role assignments for this space.")}</p>
        <button type="button" className={adding ? "st-btn" : "st-btn st-primary"} disabled={action.busy} onClick={() => setAdding(v => !v)}>
          <Icon name={adding ? "close" : "plus"} size={16} />{adding ? t("收起", "Close") : t("邀请或添加授权", "Invite or grant")}
        </button>
      </div>
      {adding && <div className="st-stack">
        <Tabs value={mode} choose={setMode} items={{ invite: t("生成邀请", "Invitation"), grant: t("直接授权", "Direct access") }} />
        <form key={mode} className="cm-form" onSubmit={commit}>
          <Label title={t("角色", "Role")}><Picker options={roles} name="role" /></Label>
          {mode === "invite" ? <>
            <Label title={t("有效期（小时）", "Valid for (hours)")}><input className="st-field" name="hours" type="number" min={1} defaultValue={72} required /></Label>
            <Label title={t("使用次数", "Number of uses")}><input className="st-field" name="uses" type="number" min={1} defaultValue={1} required /></Label>
          </> : <>
            <Label title={t("授权对象", "Subject")}><Picker name="subject_type" options={subjects} /></Label>
            <Label title={t("对象 ID", "Subject ID")}><input className="st-field" name="subject_id" placeholder="UUID" required /></Label>
            <Label title={t("规则", "Rule")}><Picker name="effect" options={{ allow: t("允许", "Allow"), deny: t("拒绝", "Deny") }} /></Label>
            <p className="cm-hint">{t("填写账户设置中的用户 ID 或智能体 ID。拒绝规则会覆盖允许规则，请谨慎操作。", "Use the user ID from Account or an agent ID. Deny rules override existing permissions.")}</p>
          </>}
          <button type="submit" className="st-btn st-primary" disabled={action.busy}>
            {mode === "invite" ? t("生成邀请码", "Generate code") : t("添加授权记录", "Add rule")}
          </button>
        </form>
      </div>}
      {token && <div className="st-stack">
        <p className="cm-hint">{t("请妥善保存邀请码并仅分享给受邀协作者，离开此页后不再明文显示。", "Keep the invitation code private. It will not be shown again once you leave.")}</p>
        <div className="cm-inline"><input className="st-field" aria-label={t("新邀请码", "Generated code")} readOnly value={token} onFocus={e => e.currentTarget.select()} />
          <button type="button" className="st-btn" onClick={() => action.run(async () => {
            await navigator.clipboard.writeText(token);
            setCopied(true);
          })}>{copied ? t("已复制", "Copied") : t("复制", "Copy")}</button>
        </div>
      </div>}
      {action.feedback}
      <div>
        {rows.map(row => <div className="cm-person" key={row.id}>
          <div className="cm-main">
            <h3>{row.subject_id === user.id ? user.name : subjects[row.subject_type] ?? row.subject_type}</h3>
            {row.subject_id && <p>{row.subject_id}</p>}
          </div>
          <span className="cm-badge">{role[row.role] ?? row.role}</span>
          <small className={row.effect === "deny" ? "cm-danger" : "st-muted"}>{row.effect === "allow" ? t("允许", "Allow") : t("拒绝", "Deny")}</small>
        </div>)}
      </div>
    </>}
  </>;
}
