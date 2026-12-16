import { useState, type FormEvent } from "react";
import { request } from "../studio-kit";
import { Icon } from "../icons";
import { SpaceAccess } from "./access";
import { Label, Picker, roleNames, Tabs, useAction, useResource, type SectionProps } from "./shared";

type Group = { id: string; name: string; description: string; unit_id?: string; parent_unit_id?: string };
type Organization = Group & { slug: string };
type Member = {
  id: string; display_name: string; email: string; role: string; status: string; unit_id?: string; team_id?: string;
};
type TeamTab = "members" | "teams" | "units" | "access";
const orgPath = "/api/v1/organizations";

export function Team(props: SectionProps) {
  const { locale: { t } } = props;
  const [tab, setTab] = useState<TeamTab>("members");
  return <>
    <Tabs value={tab} choose={setTab} items={{
      members: t("组织成员", "Members"), teams: t("团队", "Teams"), units: t("部门", "Departments"), access: t("空间权限", "Space access"),
    }} />
    {tab === "access" ? <SpaceAccess {...props} /> : <Directory {...props} tab={tab} />}
  </>;
}

function Directory(props: SectionProps & { tab: Exclude<TeamTab, "access"> }) {
  const { locale, demo, tab } = props;
  const { t } = locale;
  const orgs = useResource<{ organizations: Organization[] | null }>(props, orgPath, {
    organizations: [{ id: "coast", name: t("海岸编辑部", "Coast editorial"), description: "", slug: "coast" }],
  });
  const [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false);
  const action = useAction(locale);
  const items = orgs.data?.organizations ?? [];
  const id = items.find(item => item.id === selected)?.id ?? items[0]?.id;
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    action.run(async () => {
      const result = demo ? { id: crypto.randomUUID() } :
        await request<{ id: string }>(orgPath, { method: "POST", body: JSON.stringify(body) });
      if (demo) {
        if (body.slug && items.some(item => item.slug === body.slug)) throw new Error(t("这个标识已使用。", "This handle is taken."));
        orgs.updatePreview({ organizations: [...items, { ...result, name: body.name, slug: body.slug, description: body.description }] });
      } else orgs.refresh();
      setAdding(false);
      setSelected(result.id);
    });
  };

  return <section className="st-panel st-stack">
    {orgs.status}{action.feedback}
    {orgs.data && <>
      {id && <div className="cm-between">
        <Picker options={Object.fromEntries(items.map(org => [org.id, org.name]))} value={id}
          onChange={setSelected} disabled={action.busy} label={t("选择组织", "Organization")} />
        <button type="button" className="cm-action" onClick={() => setAdding(!adding)}>
          <Icon name={adding ? "close" : "plus"} size={16} />{adding ? t("取消", "Cancel") : t("新建组织", "New organization")}
        </button>
      </div>}
      {(adding || !id) && <form onSubmit={create} className="cm-form">
        <h3>{t("新建组织", "Create an organization")}</h3>
        <Label title={t("组织名称", "Name")}><input className="st-field" name="name" required /></Label>
        <Label title={t("标识（可选）", "Handle (optional)")}><input className="st-field" name="slug" placeholder="coast" /></Label>
        <Label title={t("简介", "Description")}><input className="st-field" name="description" /></Label>
        <button type="submit" className="st-btn st-primary" disabled={action.busy}>{t("创建组织", "Create organization")}</button>
      </form>}
      {id && !adding && <People {...props} org={id} tab={tab} key={id + tab} />}
    </>}
  </section>;
}

function People(props: SectionProps & { org: string; tab: Exclude<TeamTab, "access"> }) {
  const { locale, org, tab, user, demo } = props;
  const { t } = locale;
  const [form, showForm] = useState(false);
  const [term, search] = useState("");
  const action = useAction(locale);
  const base = orgPath + "/" + encodeURIComponent(org);
  const path = base + "/" + tab;
  const sample = org === "coast";
  const units = useResource<{ units: Group[] | null }>(props, base + "/units", { units: sample ? [
    { id: "books", name: t("出版部", "Publishing"), description: t("编辑与设计", "Editorial and design") },
  ] : [] });
  const teams = useResource<{ teams: Group[] | null }>(props, base + "/teams", { teams: sample ? [
    { id: "editors", name: t("编辑组", "Editorial"), unit_id: "books", description: t("内容与选题", "Stories and features") },
    { id: "design", name: t("设计组", "Design"), unit_id: "books", description: t("插画与版式", "Illustration and layout") },
  ] : [] });
  const members = useResource<{ members: Member[] | null }>(props, base + "/members", { members: sample ? [
    { id: "coast", display_name: user.name, email: user.email || "linyu@xingyu.space", role: "admin", status: "active", team_id: "editors", unit_id: "books" },
    { id: "forest", display_name: t("林澈", "Lin Che"), email: "linche@xingyu.space", role: "member", status: "active", team_id: "editors", unit_id: "books" },
    { id: "port", display_name: t("森真纪", "Maki Mori"), email: "mori@xingyu.space", role: "member", status: "active", team_id: "design", unit_id: "books" },
  ] : [] });
  const unitList = units.data?.units ?? [];
  const teamList = teams.data?.teams ?? [];
  const memberList = members.data?.members ?? [];
  const role = roleNames(locale);
  const roles = { member: role.member, admin: role.admin };
  const none = t("未分配", "Unassigned");
  const unitNames = Object.fromEntries(unitList.map(item => [item.id, item.name]));
  const teamNames = Object.fromEntries(teamList.map(item => [item.id, item.name]));
  const label = { members: t("成员", "Members"), units: t("部门", "Departments"), teams: t("团队", "Teams") }[tab];
  const addLabel = { members: t("添加成员", "Add member"), units: t("新建部门", "New department"), teams: t("新建团队", "New team") }[tab];
  const rows: (Member | Group)[] = { members: memberList, teams: teamList, units: unitList }[tab];
  const filtered = rows.filter(row => ("email" in row ? row.display_name + " " + row.email : row.name).toLowerCase().includes(term.toLowerCase().trim()));
  const resource = { members, teams, units }[tab];

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const input = (key: string) => String(fields.get(key) || "").trim();
    const unit = input("unit_id") || undefined;
    const group = { name: input("name"), description: input("description"), unit_id: unit, parent_unit_id: input("parent_unit_id") || undefined };
    const member = { email: input("email"), display_name: input("display_name") || input("email"), role: input("role"), unit_id: unit, team_id: input("team_id") || undefined };
    if (tab === "members" && !window.confirm(t("确认添加成员", "Add member") + " " + member.email + " · " + role[member.role] + "?")) return;
    action.run(async () => {
      if (!demo) {
        await request(path, { method: "POST", body: JSON.stringify(tab === "members" ? member : group) });
        resource.refresh();
      } else {
        const id = crypto.randomUUID();
        if (tab === "members") members.updatePreview({ members: [...memberList, { ...member, id, status: "active" }] });
        if (tab === "units") units.updatePreview({ units: [...unitList, { ...group, id }] });
        if (tab === "teams") teams.updatePreview({ teams: [...teamList, { ...group, id }] });
      }
      search("");
      showForm(false);
    }, t("已添加", "Added"));
  }

  function remove(row: Member | Group) {
    const name = "email" in row ? row.email : row.name;
    if (!window.confirm(t("确认移除", "Remove") + " “" + name + "”?")) return;
    action.run(async () => {
      if (demo) {
        if (tab === "members") members.updatePreview({ members: memberList.filter(item => item.id !== row.id) });
        if (tab === "teams") teams.updatePreview({ teams: teamList.filter(item => item.id !== row.id) });
        if (tab === "units") units.updatePreview({ units: unitList.filter(item => item.id !== row.id) });
      } else {
        await request(path + "/" + encodeURIComponent(row.id), { method: "DELETE" });
        resource.refresh();
      }
    }, t("已移除", "Removed"));
  }

  function updateRole(person: Member, next: string) {
    if (!window.confirm(t("更改角色", "Change role") + " · " + person.display_name + " → " + role[next] + "?")) return;
    action.run(async () => {
      if (demo) members.updatePreview({ members: memberList.map(item => item === person ? { ...person, role: next } : item) });
      else {
        await request(path + "/" + encodeURIComponent(person.id), { method: "PATCH", body: JSON.stringify({ role: next }) });
        members.refresh();
      }
    }, t("角色已更新", "Role updated"));
  }

  return <div key={tab} className="cm-directory st-stack">
    <div className="cm-between">
      <h2 className="st-title">{label} <span className="cm-count">{rows.length}</span></h2>
      <button type="button" className="st-btn st-primary" disabled={action.busy || !resource.data} onClick={() => showForm(!form)}>
        <Icon name={form ? "close" : "plus"} size={16} />{form ? t("取消", "Cancel") : addLabel}</button>
    </div>
    {resource.status}{action.feedback}
    {form && <form className="cm-form" onSubmit={add}>
      {tab === "members" ? <>
        <Label title={t("成员邮箱", "Email")}><input className="st-field" name="email" type="email" required /></Label>
        <Label title={t("显示名称", "Display name")}><input className="st-field" name="display_name" /></Label>
        <Label title={t("组织角色", "Organization role")}><Picker name="role" options={roles} /></Label>
        <Label title={t("团队", "Team")}><Picker name="team_id" options={{ "": none, ...teamNames }} /></Label>
      </> : <>
        <Label title={t("名称", "Name")}><input className="st-field" name="name" required /></Label>
        <Label title={t("简介", "Description")}><input className="st-field" name="description" /></Label>
      </>}
      <Label title={tab === "units" ? t("上级部门", "Parent department") : t("部门", "Department")}>
        <Picker name={tab === "units" ? "parent_unit_id" : "unit_id"} options={{ "": none, ...unitNames }} />
      </Label>
      <button type="submit" className="st-btn st-primary" disabled={action.busy}>{addLabel}</button>
      {tab === "members" && <p className="cm-hint">{t("添加到组织名册后，可在「空间权限」中另行邀请协作。", "The roster is separate from space access. Create an invitation there to collaborate.")}</p>}
    </form>}
    <label className="cm-search">
      <Icon name="search" size={17} /><input type="search" placeholder={t("搜索名称或邮箱", "Search names and emails")} value={term} onChange={event => search(event.currentTarget.value)} />
    </label>
    <div>
      {filtered.map(row => {
        const name = "email" in row ? row.display_name : row.name;
        const detail = "email" in row ? row.email : row.description;
        const affiliation = "email" in row ? teamNames[row.team_id ?? ""] ?? unitNames[row.unit_id ?? ""]
          : unitNames[row.parent_unit_id ?? row.unit_id ?? ""];
        return <div className="cm-person" key={row.id}>
          {demo && ["coast", "forest", "port"].includes(row.id)
            ? <img src={"/images/islands/" + row.id + "-avatar.webp"} alt="" />
            : <span className="cm-icon">{name.slice(0, 1).toUpperCase()}</span>}
          <div className="cm-main"><h3>{name}</h3><p>{detail}</p></div>
          {affiliation && <span className="cm-badge">{affiliation}</span>}
          <div className="cm-actions">
            {"email" in row && <Picker value={row.role} options={{ ...roles, [row.role]: role[row.role] ?? row.role }} label={name + " · " + t("角色", "Role")}
              disabled={action.busy} onChange={next => updateRole(row, next)} />}
            <button type="button" className="cm-action cm-danger" disabled={action.busy} onClick={() => remove(row)}>{t("移除", "Remove")}</button>
          </div>
        </div>;
      })}
      {resource.data && filtered.length === 0 && <p className="cm-empty">{term ? t("没有匹配结果。", "No matches.") : t("还没有记录。", "No entries yet.")}</p>}
    </div>
  </div>;
}
