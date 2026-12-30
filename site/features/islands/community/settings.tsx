"use client";

import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { request, studioUrl } from "../studio-kit";
import { useThemeMode } from "@/features/navigation/ThemeToggle";
import {
  IslandAvatar,
  randomAvatarSeed,
  setDemoAvatarSeed,
  setDemoAvatarUrl,
  setLiveUserOverride,
  uploadImageBlob,
  useResolvedUserProfile,
} from "../avatar";
import { Icon, type SymbolName } from "../icons";
import { Label, roleNames, Tabs, useAction, useResource, type SectionProps } from "./shared";
import { Usage } from "./usage";
import { Enterprise } from "./enterprise";
import { SecurityKeys } from "./key-vault";
import "./settings.css";

const Markdown = lazy(() => import("@/features/markdown/MarkdownRenderer"));

type SectionKey = "profile" | "sites" | "appearance" | "pages" | "categories" | "keys" | "enterprise" | "usage";

type Site = {
  id: string;
  title: string;
  subtitle: string;
  handle: string;
  status: string;
  custom_domain?: string;
  avatar_url?: string;
  avatar_seed?: string;
  avatar_source?: string;
  own_avatar_url?: string;
  own_avatar_seed?: string;
  cover_url?: string;
  cover_preset?: string;
};
type Category = { id: string; name: string; slug: string; description: string };
type PublicPage = { title: string; subtitle: string; content_markdown: string };
type MePatchResponse = { display_name: string; avatar_url: string; avatar_seed: string };
type SitePatchResponse = {
  id: string;
  handle: string;
  title: string;
  subtitle: string;
  avatar_url: string;
  avatar_seed: string;
  avatar_source: string;
  own_avatar_url: string;
  own_avatar_seed: string;
  cover_url: string;
  cover_preset: string;
};

const COVER_PRESETS = [
  { id: "coast", zh: "海风灯塔", en: "Coast" },
  { id: "forest", zh: "林间阅读", en: "Forest" },
  { id: "port", zh: "暖阳港口", en: "Port" },
] as const;

export function Settings(props: SectionProps) {
  const { t } = props.locale;
  const [section, select] = useState<SectionKey>(() => {
    if (typeof window === "undefined") return "profile";
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (tab === "sites" || tab === "appearance" || tab === "keys" || tab === "pages" || tab === "categories" || tab === "enterprise" || tab === "usage") {
      return tab;
    }
    return "profile";
  });
  const [railOpen, setRailOpen] = useState(false);
  const dirtyRef = useRef(false);
  const abandonChanges = () => !dirtyRef.current || window.confirm(t("离开会丢失未保存的页面修改，继续吗？", "Leave and discard unsaved changes?"));

  function choose(next: SectionKey) {
    if (next !== section && abandonChanges()) select(next);
    setRailOpen(false);
  }

  const groups: Array<{ label: string; items: Array<{ key: SectionKey; icon?: SymbolName; label: string }> }> = [
    {
      label: t("常规", "General"),
      items: [
        { key: "profile", icon: "users", label: t("个人资料", "Profile") },
        { key: "sites", icon: "globe", label: t("发布站点", "Sites") },
        { key: "appearance", icon: "tune", label: t("外观与语言", "Appearance") },
      ],
    },
    {
      label: t("内容", "Content"),
      items: [
        { key: "pages", icon: "page", label: t("公共页面", "Pages") },
        { key: "categories", icon: "layers", label: t("分类", "Categories") },
      ],
    },
    {
      label: t("安全与集成", "Security & SSO"),
      items: [
        { key: "keys", label: t("安全密钥", "E2EE Keys") },
        { key: "enterprise", icon: "link", label: t("企业身份与协议", "SSO & Protocols") },
      ],
    },
    {
      label: t("系统", "System"),
      items: [
        { key: "usage", icon: "grid", label: t("用量与诊断", "Usage") },
      ],
    },
  ];

  const meta: Record<SectionKey, [string, string]> = {
    profile: [t("个人资料", "Profile"), t("头像、昵称与账号基础信息", "Portrait, display name and account details")],
    sites: [t("发布站点", "Publishing sites"), t("管理博客形象、独立头像与封面", "Customize blog identity, portrait and cover")],
    appearance: [t("外观与语言", "Appearance & language"), t("切换浅深色主题与界面语言", "Choose theme polarity and display language")],
    pages: [t("公共页面", "Public pages"), t("面向所有访客公开展示的「关于」与「接入指南」", "Public About and connection guide pages")],
    categories: [t("文章分类", "Post categories"), t("整理与维护站点文章分类", "Organize categories across your publications")],
    keys: [t("安全密钥 (E2EE)", "E2EE Keys"), t("管理双套件端到端加密密钥与解锁状态", "Manage dual-suite encryption keys and unlock state")],
    enterprise: [t("企业身份与协议", "SSO & Protocols"), t("单点登录、令牌与外部协议配置", "SSO, access tokens and protocol settings")],
    usage: [t("用量与诊断", "Usage & diagnostics"), t("查看存储配额与运行诊断信息", "Check storage quota and runtime diagnostics")],
  };

  return (
    <div className={"stg-shell" + (railOpen ? " is-rail-open" : "")}>
      {railOpen && <button type="button" className="xy-drawer-scrim" aria-label={t("关闭设置菜单", "Close settings menu")} onClick={() => setRailOpen(false)} />}
      <nav className="stg-rail" aria-label={t("设置导航", "Settings navigation")}>
        {groups.map(group => (
          <div key={group.label} className="stg-group">
            <div className="stg-group-label">{group.label}</div>
            {group.items.map(item => (
              <button
                key={item.key}
                type="button"
                className={"stg-nav-btn" + (section === item.key ? " is-on" : "")}
                aria-current={section === item.key ? "page" : undefined}
                onClick={() => choose(item.key)}
              >
                {item.icon ? (
                  <Icon name={item.icon} size={15} />
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="4" y="11" width="16" height="10" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                )}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="stg-main">
        <div className="stg-col">
          <header className="stg-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button type="button" className="xy-drawer-inline-btn" aria-label={t("展开设置菜单", "Show settings menu")} onClick={() => setRailOpen(true)}>
                <Icon name="menu" size={16} />
              </button>
              <h1>{meta[section][0]}</h1>
            </div>
            <p>{meta[section][1]}</p>
          </header>

          {section === "profile" && <ProfileSection {...props} />}
          {section === "sites" && <SitesSection {...props} />}
          {section === "appearance" && <AppearanceSection {...props} />}
          {section === "pages" && <Pages {...props} dirtyRef={dirtyRef} abandonChanges={abandonChanges} />}
          {section === "categories" && <Categories {...props} />}
          {section === "keys" && <SecurityKeys {...props} />}
          {section === "enterprise" && <Enterprise {...props} />}
          {section === "usage" && <Usage {...props} />}
        </div>
      </div>
    </div>
  );
}

function ProfileSection(props: SectionProps) {
  const { locale, user, demo } = props;
  const { t } = locale;
  const avatarKey = user.id || user.email || user.name;
  const resolved = useResolvedUserProfile(user, demo);
  const [rollBatch, setRollBatch] = useState(0);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [showUrlBox, setShowUrlBox] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const action = useAction(locale);
  const shownName = nameDraft ?? resolved.name;
  const candidateSeeds = Array.from({ length: 6 }, (_, i) => `${avatarKey}:pick-${rollBatch}-${i}`);

  function saveMe(patch: { display_name?: string; avatar_url?: string; avatar_seed?: string }, doneMsg: string) {
    action.run(async () => {
      if (demo) {
        if (patch.avatar_url !== undefined) setDemoAvatarUrl(avatarKey, patch.avatar_url);
        if (patch.avatar_seed !== undefined) setDemoAvatarSeed(avatarKey, patch.avatar_seed);
        if (patch.display_name !== undefined) setNameDraft(patch.display_name);
        return;
      }
      const res = await request<MePatchResponse>("/api/v1/me", { method: "PATCH", body: JSON.stringify(patch) });
      setLiveUserOverride(user.id, { name: res.display_name, avatar_url: res.avatar_url, avatar_seed: res.avatar_seed });
      setNameDraft(null);
    }, doneMsg);
  }

  function handleUpload(file: File | undefined) {
    if (!file) return;
    action.run(async () => {
      const url = await uploadImageBlob(file, demo, "public", t, { maxDim: 512 });
      if (demo) {
        setDemoAvatarUrl(avatarKey, url);
        return;
      }
      const res = await request<MePatchResponse>("/api/v1/me", {
        method: "PATCH",
        body: JSON.stringify({ avatar_url: url }),
      });
      setLiveUserOverride(user.id, { name: res.display_name, avatar_url: res.avatar_url, avatar_seed: res.avatar_seed });
    }, t("头像已上传并同步。", "Avatar uploaded and synced."));
  }

  return (
    <div className="stg-rows">
      <div className="stg-profile-hero">
        <IslandAvatar seed={resolved.avatarSeed} src={resolved.avatarUrl} size={64} alt={resolved.name} />
        <div className="stg-profile-meta">
          <strong>{resolved.name}</strong>
          <small>{user.email || "linyu@xingyu.space"}</small>
        </div>
        <span className="cm-badge">{roleNames(locale)[user.role] ?? user.role}</span>
        <div className="stg-row-ctrl">
          <button type="button" className="st-btn" disabled={action.busy} onClick={() => fileRef.current?.click()}>
            {t("上传图片", "Upload")}
          </button>
          <button
            type="button"
            className="st-btn"
            disabled={action.busy}
            onClick={() => saveMe({ avatar_url: "", avatar_seed: randomAvatarSeed(avatarKey) }, t("已切换为随机头像。", "Switched to a new avatar."))}
          >
            {t("随机头像", "Randomize")}
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          hidden
          onChange={e => { handleUpload(e.target.files?.[0]); e.target.value = ""; }}
        />
      </div>

      {action.feedback}

      {!demo && (
        <div className="stg-row">
          <div className="stg-row-meta">
            <strong>{t("显示名称", "Display name")}</strong>
            <small>{t("在工作台与协作记录中展示", "Shown across studio and collaboration")}</small>
          </div>
          <form className="stg-inline-form" onSubmit={e => {
            e.preventDefault();
            const trimmed = shownName.trim();
            if (trimmed) saveMe({ display_name: trimmed }, t("昵称已保存。", "Display name saved."));
          }}>
            <input className="st-field" value={shownName} maxLength={80} onChange={e => setNameDraft(e.target.value)} aria-label={t("显示名称", "Display name")} />
            <button type="submit" className="st-btn st-primary" disabled={action.busy || !shownName.trim() || shownName.trim() === resolved.name}>
              {t("保存", "Save")}
            </button>
          </form>
        </div>
      )}

      <div className="stg-row is-stack">
        <div className="cm-between">
          <div className="stg-row-meta">
            <strong>{t("手绘头像挑选", "Gouache avatars")}</strong>
            <small>{t("点击任意头像立即同步到个人资料与跟随账号的博客", "Click any portrait to sync across your profile and linked sites")}</small>
          </div>
          <div className="stg-row-ctrl">
            <button type="button" className="cm-action" onClick={() => setRollBatch(n => n + 1)}>{t("换一批", "More")}</button>
            <button type="button" className="cm-action" onClick={() => { setUrlDraft(resolved.avatarUrl); setShowUrlBox(v => !v); }}>
              {showUrlBox ? t("收起外链", "Hide URL") : t("图片链接", "Image URL")}
            </button>
            {(resolved.avatarUrl || resolved.avatarSeed !== avatarKey) && (
              <button type="button" className="cm-action" disabled={action.busy} onClick={() => saveMe({ avatar_url: "", avatar_seed: "" }, t("已恢复默认头像。", "Reset to default avatar."))}>
                {t("恢复默认", "Reset")}
              </button>
            )}
          </div>
        </div>
        <div className="stg-swatches">
          {candidateSeeds.map(s => (
            <button
              key={s}
              type="button"
              className={!resolved.avatarUrl && resolved.avatarSeed === s ? "stg-swatch is-on" : "stg-swatch"}
              disabled={action.busy}
              onClick={() => saveMe({ avatar_url: "", avatar_seed: s }, t("头像已保存并同步。", "Avatar saved and synced."))}
              title={t("点击设为头像", "Use this avatar")}
            >
              <IslandAvatar seed={s} size={46} />
            </button>
          ))}
        </div>
        {showUrlBox && (
          <form className="stg-inline-form" onSubmit={e => {
            e.preventDefault();
            saveMe({ avatar_url: urlDraft.trim() }, t("头像链接已保存。", "Avatar URL saved."));
            setShowUrlBox(false);
          }}>
            <input className="st-field" value={urlDraft} placeholder="https://example.com/avatar.webp" onChange={e => setUrlDraft(e.target.value)} aria-label={t("头像图片链接", "Avatar image URL")} />
            <button type="submit" className="st-btn st-primary" disabled={action.busy}>{t("应用", "Apply")}</button>
          </form>
        )}
      </div>

      <div className="stg-row">
        <div className="stg-row-meta">
          <strong>{t("用户 ID", "User ID")}</strong>
          <small>{t("调用 API 或排查权限时使用", "Used for API calls and support")}</small>
        </div>
        <code>{user.id}</code>
      </div>
    </div>
  );
}

function SitesSection(props: SectionProps) {
  const { locale, user, demo } = props;
  const { t } = locale;
  const [editingSiteId, setEditingSiteId] = useState("");
  const canManageSites = user.role === "admin" || user.role === "owner";
  const sites = useResource<{ sites: Site[] | null }>(props, "/api/v1/sites", {
    sites: [{
      id: "linyu",
      title: t("海边手记", "Coastal diary"),
      handle: "linyu",
      subtitle: t("风、潮汐与日常生活", "Wind, tides and everyday life"),
      status: "active",
      avatar_source: "account",
      cover_preset: "coast",
    }],
  });

  return (
    <div className="stg-rows">
      {sites.status}
      {sites.data?.sites?.map(site => {
        const isEditing = editingSiteId === site.id;
        const sourceLabel = site.avatar_source === "site"
          ? t("独立头像", "Custom")
          : site.avatar_source === "account"
            ? t("跟随账号", "Account")
            : t("默认", "Default");
        return (
          <div key={site.id} className="stg-site-item">
            <div className="stg-site-top">
              <IslandAvatar seed={site.avatar_seed || site.handle} src={site.avatar_url} size={46} alt={site.title} />
              <div className="stg-row-meta">
                <strong>{site.title} <small style={{ fontWeight: 400 }}>@{site.handle}</small></strong>
                <small>{site.custom_domain || site.subtitle}</small>
              </div>
              <span className="cm-badge">{site.status === "active" ? sourceLabel : site.status}</span>
              {site.status === "active" && (
                <div className="stg-row-ctrl">
                  {canManageSites && (
                    <button type="button" className="st-btn" onClick={() => setEditingSiteId(isEditing ? "" : site.id)}>
                      {isEditing ? t("收起", "Close") : t("装扮站点", "Customize")}
                    </button>
                  )}
                  <a href={studioUrl("publish", demo, { site: site.id })} data-route-transition="none" className="st-btn">{t("管理文章", "Posts")}</a>
                  <a href={demo ? "/studio/blog?demo=1" : "/blog/" + encodeURIComponent(site.handle)} data-route-transition="none" className="cm-action">{t("访问", "Open")}<Icon name="external" size={14} /></a>
                </div>
              )}
            </div>
            {isEditing && (
              <SiteAppearanceEditor
                site={site}
                demo={demo}
                locale={locale}
                onSaved={next => {
                  const list = (sites.data?.sites ?? []).map(item => item.id === site.id ? { ...item, ...next } : item);
                  if (demo) sites.updatePreview({ sites: list });
                  else sites.refresh();
                  setEditingSiteId("");
                }}
              />
            )}
          </div>
        );
      })}
      {sites.data && !sites.data.sites?.length && <p className="cm-empty">{t("还没有绑定的博客。", "No blogs are connected yet.")}</p>}
    </div>
  );
}

function AppearanceSection({ locale }: SectionProps) {
  const { t } = locale;
  const { mode, choose } = useThemeMode();
  return (
    <div className="stg-rows">
      <div className="stg-row">
        <div className="stg-row-meta">
          <strong>{t("主题外观", "Theme")}</strong>
          <small>{t("星屿海岸色板，自动适配工作台与公开阅读页", "Xingyu coastal palette across studio and reader")}</small>
        </div>
        <div className="stg-seg" role="group" aria-label={t("主题外观", "Theme")}>
          {([
            ["light", t("浅色", "Light"), "light"],
            ["dark", t("深色", "Dark"), "dark"],
            ["system", t("跟随系统", "System"), "system"],
          ] as const).map(([key, label, icon]) => (
            <button key={key} type="button" className={mode === key ? "is-on" : ""} aria-pressed={mode === key} onClick={() => choose(key)}>
              <Icon name={icon} size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="stg-row">
        <div className="stg-row-meta">
          <strong>{t("界面语言", "Language")}</strong>
          <small>{t("切换工作台按钮与提示语言（不影响你的正文内容）", "Switch UI copy without changing your documents")}</small>
        </div>
        <button className="st-btn" type="button" onClick={locale.changeLanguage}>
          <Icon name="globe" size={15} />
          <span>{t("切换到 English", "切换到中文")}</span>
        </button>
      </div>
    </div>
  );
}

function SiteAppearanceEditor({ site, demo, locale, onSaved }: {
  site: Site;
  demo: boolean;
  locale: SectionProps["locale"];
  onSaved: (next: Partial<Site>) => void;
}) {
  const { t } = locale;
  const [title, setTitle] = useState(site.title);
  const [subtitle, setSubtitle] = useState(site.subtitle);
  const [avatarUrl, setAvatarUrl] = useState(site.own_avatar_url || "");
  const [avatarSeed, setAvatarSeed] = useState(site.own_avatar_seed || "");
  const [coverUrl, setCoverUrl] = useState(site.cover_url || "");
  const [coverPreset, setCoverPreset] = useState(site.cover_preset || "coast");
  const [batch, setBatch] = useState(0);
  const avatarFileRef = useRef<HTMLInputElement>(null);
  const coverFileRef = useRef<HTMLInputElement>(null);
  const action = useAction(locale);
  const candidates = Array.from({ length: 6 }, (_, i) => `${site.handle}:site-${batch}-${i}`);

  const previewAvatarUrl = avatarUrl || (!avatarSeed ? site.avatar_url : "");
  const previewAvatarSeed = avatarSeed || (!avatarUrl ? (site.avatar_seed || site.handle) : site.handle);
  const previewCoverSrc = coverUrl || `/images/islands/${coverPreset === "forest" || coverPreset === "port" ? coverPreset : "coast"}.webp`;

  function uploadFor(kind: "avatar" | "cover", file: File | undefined) {
    if (!file) return;
    action.run(async () => {
      const url = await uploadImageBlob(file, demo, "public", t, { maxDim: kind === "cover" ? 1600 : 512 });
      if (kind === "avatar") {
        setAvatarUrl(url);
        setAvatarSeed("");
      } else {
        setCoverUrl(url);
      }
    }, t("图片已上传，点击保存后生效。", "Image uploaded. Click Save to apply."));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    action.run(async () => {
      const payload = {
        title: cleanTitle,
        subtitle: subtitle.trim(),
        avatar_url: avatarUrl.trim(),
        avatar_seed: avatarSeed.trim(),
        cover_url: coverUrl.trim(),
        cover_preset: coverPreset,
      };
      if (demo) {
        onSaved({
          ...payload,
          avatar_source: payload.avatar_url || payload.avatar_seed ? "site" : "account",
        });
        return;
      }
      const res = await request<SitePatchResponse>("/api/v1/sites/" + encodeURIComponent(site.id), {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      onSaved(res);
    }, t("站点形象已保存。", "Site appearance saved."));
  }

  return (
    <form className="stg-site-editor" onSubmit={submit}>
      {action.feedback}
      <Label title={t("博客标题", "Site title")}>
        <input className="st-field" value={title} maxLength={120} required onChange={e => setTitle(e.target.value)} />
      </Label>
      <Label title={t("一句话简介", "Subtitle")}>
        <input className="st-field" value={subtitle} maxLength={240} onChange={e => setSubtitle(e.target.value)} />
      </Label>

      <div className="st-stack">
        <div className="cm-between">
          <span className="cm-hint">{t("站点头像（留空自动跟随账号头像）", "Site avatar (blank follows account)")}</span>
          <div className="stg-row-ctrl">
            <button type="button" className="st-btn" disabled={action.busy} onClick={() => avatarFileRef.current?.click()}>{t("上传头像", "Upload")}</button>
            <button type="button" className="cm-action" onClick={() => { setAvatarUrl(""); setAvatarSeed(""); }}>{t("跟随账号", "Follow account")}</button>
            <button type="button" className="cm-action" onClick={() => setBatch(n => n + 1)}>{t("换一批", "More")}</button>
          </div>
        </div>
        <div className="stg-swatches">
          <IslandAvatar seed={previewAvatarSeed} src={previewAvatarUrl} size={46} alt={title} />
          {candidates.map(s => (
            <button
              key={s}
              type="button"
              className={!avatarUrl && avatarSeed === s ? "stg-swatch is-on" : "stg-swatch"}
              onClick={() => { setAvatarUrl(""); setAvatarSeed(s); }}
            >
              <IslandAvatar seed={s} size={38} />
            </button>
          ))}
        </div>
        <input
          className="st-field"
          value={avatarUrl}
          placeholder={t("或输入图片链接 https://...", "Or paste image URL https://...")}
          onChange={e => { setAvatarUrl(e.target.value); if (e.target.value.trim()) setAvatarSeed(""); }}
        />
        <input ref={avatarFileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden onChange={e => { uploadFor("avatar", e.target.files?.[0]); e.target.value = ""; }} />
      </div>

      <div className="st-stack">
        <div className="cm-between">
          <span className="cm-hint">{t("顶部封面", "Cover banner")}</span>
          <div className="stg-row-ctrl">
            <button type="button" className="st-btn" disabled={action.busy} onClick={() => coverFileRef.current?.click()}>{t("上传封面", "Upload cover")}</button>
            {coverUrl && <button type="button" className="cm-action" onClick={() => setCoverUrl("")}>{t("改用预设", "Use preset")}</button>}
          </div>
        </div>
        <img className="stg-cover-preview" src={previewCoverSrc} alt="" />
        <div className="stg-cover-grid">
          {COVER_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className={!coverUrl && coverPreset === p.id ? "stg-cover-opt is-on" : "stg-cover-opt"}
              onClick={() => { setCoverUrl(""); setCoverPreset(p.id); }}
            >
              <img src={`/images/islands/${p.id}.webp`} alt="" />
              <span>{t(p.zh, p.en)}</span>
            </button>
          ))}
        </div>
        <input
          className="st-field"
          value={coverUrl}
          placeholder={t("或输入封面链接 https://...", "Or paste cover URL https://...")}
          onChange={e => setCoverUrl(e.target.value)}
        />
        <input ref={coverFileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden onChange={e => { uploadFor("cover", e.target.files?.[0]); e.target.value = ""; }} />
      </div>

      <div className="cm-actions">
        <button type="submit" className="st-btn st-primary" disabled={action.busy || !title.trim()}>{t("保存站点形象", "Save appearance")}</button>
      </div>
    </form>
  );
}

function Categories(props: SectionProps) {
  const { locale, demo, user } = props;
  const { t } = locale;
  const path = "/api/v1/categories";
  const categories = useResource<{ categories: Category[] | null }>(props, path, {
    categories: [
      { id: "notes", name: t("随笔", "Notes"), slug: "notes", description: t("日常与观察", "Notes from everyday life") },
      { id: "design", name: t("设计", "Design"), slug: "design", description: t("排版、界面与阅读体验", "Type, interfaces and reading") },
    ],
  });
  const rows = categories.data?.categories ?? [];
  const action = useAction(locale);
  const [adding, setAdding] = useState(false);
  const admin = user.role === "admin" || user.role === "owner";

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const item = { name: String(fields.get("name")).trim(), slug: String(fields.get("slug")).trim(), description: String(fields.get("description")).trim() };
    action.run(async () => {
      if (!item.name) throw new Error(t("请填写分类名称。", "A name is required."));
      if (demo) {
        if (item.slug && rows.some(row => row.slug === item.slug)) throw new Error(t("标识已使用。", "This slug is in use."));
        const id = crypto.randomUUID();
        categories.updatePreview({ categories: [...rows, { ...item, id, slug: item.slug || "cat-" + id.slice(0, 6) }] });
      } else {
        await request(path, { method: "POST", body: JSON.stringify(item) });
        categories.refresh();
      }
      setAdding(false);
    }, t("分类已创建。", "Category created."));
  }

  function remove(item: Category) {
    if (!window.confirm(t("确认删除分类", "Delete category") + " “" + item.name + "”?")) return;
    action.run(async () => {
      if (demo) categories.updatePreview({ categories: rows.filter(row => row.id !== item.id) });
      else {
        await request(path + "/" + encodeURIComponent(item.id), { method: "DELETE" });
        categories.refresh();
      }
    }, t("分类已删除。", "Category removed."));
  }

  return (
    <div className="st-stack">
      <div className="cm-between">
        <span className="cm-hint">{t(`共 ${rows.length} 个分类`, `${rows.length} categor${rows.length === 1 ? "y" : "ies"}`)}</span>
        {admin && (
          <button type="button" className="st-btn st-primary" disabled={action.busy || !categories.data} onClick={() => setAdding(!adding)}>
            <Icon name={adding ? "close" : "plus"} size={15} />
            <span>{adding ? t("取消", "Cancel") : t("新建分类", "New category")}</span>
          </button>
        )}
      </div>
      {categories.status}{action.feedback}
      {admin && adding && (
        <form className="stg-site-editor" onSubmit={create}>
          <Label title={t("分类名称", "Name")}><input name="name" className="st-field" required /></Label>
          <Label title={t("标识（可选）", "Slug (optional)")}><input name="slug" className="st-field" /></Label>
          <Label title={t("描述", "Description")}><input name="description" className="st-field" /></Label>
          <button className="st-btn st-primary" type="submit" disabled={action.busy}>{t("保存分类", "Save category")}</button>
        </form>
      )}
      <div className="stg-rows">
        {rows.map(item => (
          <div key={item.id} className="stg-row">
            <div className="stg-row-meta">
              <strong>{item.name} <small style={{ fontWeight: 400 }}>/{item.slug}</small></strong>
              <small>{item.description || t("无描述", "No description")}</small>
            </div>
            {admin && <button type="button" className="cm-action cm-danger" disabled={action.busy} onClick={() => remove(item)}>{t("删除", "Delete")}</button>}
          </div>
        ))}
        {categories.data && !rows.length && <p className="cm-empty">{t("还没有分类。", "No categories yet.")}</p>}
      </div>
    </div>
  );
}

function Pages(props: SectionProps & { dirtyRef: { current: boolean }; abandonChanges: () => boolean }) {
  const [slug, setSlug] = useState<"about" | "connect">("about");
  const { t } = props.locale;
  const sample = slug === "about" ? {
    title: t("关于海边手记", "About Coastal diary"), subtitle: t("风、潮汐与日常生活", "Wind, tides and everyday life"),
    content_markdown: t("从家走到海边只要十分钟。\n\n我在这里写下沿途看见的人、书和天气。", "The sea is a ten-minute walk from home.\n\nI write here about people, books and the weather along the way."),
  } : {
    title: t("接入星屿", "Connect to Xingyu"), subtitle: t("和常用的 AI 助手一起写作", "Write with your AI assistant"),
    content_markdown: t("在工作台中打开 **AI 连接**，选择适合的授权方式。", "Open **AI connections** in your studio to choose how to grant access."),
  };
  const page = useResource<PublicPage>(props, "/api/v1/pages/" + slug, sample, true);
  return (
    <div className="st-stack">
      <Tabs value={slug} choose={next => { if (next !== slug && props.abandonChanges()) setSlug(next); }}
        items={{ about: t("关于", "About"), connect: t("接入指南", "Connection guide") }} />
      <p className="cm-hint">{t("这些页面面向所有访客。保存会更新当前工作区对应的公共页面。", "These pages are public. Saving publishes this workspace’s copy.")}</p>
      {page.status || <PageEditor {...props} slug={slug} key={slug} original={page.data ?? { title: "", subtitle: "", content_markdown: "" }} saveDemo={page.updatePreview} />}
    </div>
  );
}

function PageEditor({ slug, original, saveDemo, locale, demo, user, dirtyRef }: SectionProps & {
  slug: string; original: PublicPage; saveDemo: (next: PublicPage) => void; dirtyRef: { current: boolean };
}) {
  const { t } = locale;
  const [changes, setChanges] = useState<PublicPage | null>(null);
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState<PublicPage | null>(null);
  const action = useAction(locale);
  const editable = user.role === "admin" || user.role === "owner";
  const draft = changes ?? saved ?? original;

  useEffect(() => {
    if (!changes) return;
    dirtyRef.current = true;
    function stop(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", stop);
    return () => { dirtyRef.current = false; window.removeEventListener("beforeunload", stop); };
  }, [changes, dirtyRef]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || !changes || !window.confirm(t("现在更新公共页面？", "Publish the page now?"))) return;
    action.run(async () => {
      if (demo) saveDemo(draft);
      else await request("/api/v1/pages/" + slug, { method: "PUT", body: JSON.stringify(draft) });
      setSaved(draft);
      setChanges(null);
    }, t("页面已保存并更新。", "Page saved and updated."));
  }

  return (
    <form onSubmit={save} className="st-stack">
      {!editable || preview ? (
        <div className="cm-preview">
          <h2 className="st-title">{draft.title}</h2><p className="cm-hint">{draft.subtitle}</p>
          <div className="markdown-body"><Suspense fallback={<p>{t("读取中…", "Loading…")}</p>}><Markdown>{draft.content_markdown}</Markdown></Suspense></div>
        </div>
      ) : (
        <fieldset className="st-stack" disabled={action.busy}>
          <Label title={t("页面标题", "Page title")}><input className="st-field" required value={draft.title} onChange={event => setChanges({ ...draft, title: event.target.value })} /></Label>
          <Label title={t("副标题", "Subtitle")}><input className="st-field" value={draft.subtitle} onChange={event => setChanges({ ...draft, subtitle: event.target.value })} /></Label>
          <Label title={t("正文 · Markdown", "Body · Markdown")}><textarea className="st-field" rows={7} value={draft.content_markdown} onChange={event => setChanges({ ...draft, content_markdown: event.target.value })} /></Label>
        </fieldset>
      )}
      {editable && (
        <div className="cm-actions">
          <button type="button" className="st-btn" onClick={() => setPreview(!preview)}>{preview ? t("继续编辑", "Edit") : t("预览", "Preview")}</button>
          <button type="submit" className="st-btn st-primary" disabled={action.busy || !changes || !draft.title.trim()}>{t("保存并发布", "Publish changes")}</button>
        </div>
      )}
      {action.feedback}
    </form>
  );
}
