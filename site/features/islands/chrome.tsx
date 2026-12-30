"use client";

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useThemeMode } from "@/features/navigation/ThemeToggle";
import { IslandAvatar, useDemoPortraitOverride } from "./avatar";
import { Icon, Wordmark } from "./icons";
import type { Language, Profile } from "./publication";
import "./islands.css";

export function useLanguage(initial: Language) {
  const [lang, setLang] = useState(initial);
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.lang;
    root.lang = lang === "zh" ? "zh-CN" : "en";
    return () => { root.lang = previous; };
  }, [lang]);
  const changeLanguage = useCallback(() => {
    const next = lang === "zh" ? "en" : "zh";
    document.cookie = "xingyu-language=" + next + "; Path=/; SameSite=Lax; Max-Age=31536000";
    setLang(next);
  }, [lang]);
  // Keep returned references stable so callers putting t / locale in effect deps do not re-run every render.
  const t = useCallback((zh: string, en: string) => lang === "zh" ? zh : en, [lang]);
  return useMemo(() => ({ lang, changeLanguage, t }), [lang, changeLanguage, t]);
}
export type Locale = ReturnType<typeof useLanguage>;

export function Portrait({
  profile,
  size = 48,
  fluid = false,
  alt = "",
}: {
  profile: Profile;
  size?: number;
  fluid?: boolean;
  alt?: string;
}) {
  const key = profile.handle || profile.title;
  const fallbackSeed = profile.avatarSeed || key;
  const demoOverride = useDemoPortraitOverride(key, profile.sample, fallbackSeed);
  const src = profile.sample ? (demoOverride.avatarUrl || profile.avatarUrl) : profile.avatarUrl;
  const seed = profile.sample ? demoOverride.avatarSeed : fallbackSeed;
  return <IslandAvatar seed={seed} src={src} size={size} fluid={fluid} alt={alt} className="is-portrait" />;
}

function closePopOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
}

function Appearance({ t }: Locale) {
  const { mode, choose } = useThemeMode();
  const options = {
    light: t("浅色", "Light"),
    dark: t("深色", "Dark"),
    system: t("跟随系统", "System"),
  };
  const title = t("外观", "Theme") + " · " + options[mode];
  return <details className="is-pop" data-dismiss-outside="" onKeyDown={closePopOnEscape}>
    <summary className="is-icon" title={title} aria-label={title}>
      <span className="is-day"><Icon name="light" size={20} /></span>
      <span className="is-night"><Icon name="dark" size={20} /></span>
    </summary>
    <div className="is-menu">
      {(["light", "dark", "system"] as const).map(key => <button type="button" key={key} aria-pressed={mode === key}
        onClick={event => {
          choose(key);
          const details = event.currentTarget.closest("details");
          if (details) {
            details.open = false;
            details.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
          }
        }}>
        <Icon name={key} size={17} />{options[key]}{key === mode && <Icon name="check" size={16} />}
      </button>)}
    </div>
  </details>;
}

export function Preferences({ locale }: { locale: Locale }) {
  const { lang, t, changeLanguage } = locale;
  const languageLabel = t("切换到英文", "Switch to Chinese");
  return <>
    <button type="button" className="is-icon is-language" onClick={changeLanguage}
      title={languageLabel} aria-label={languageLabel}><Icon name="globe" size={18} />{lang === "zh" ? "EN" : "中文"}</button>
    <Appearance {...locale} />
  </>;
}

export function Header({ locale, children }: { locale: Locale; children?: ReactNode }) {
  const { t } = locale;
  const links = <><a href="#product">{t("产品功能", "Features")}</a>
    <a href="#blogs">{t("探索博客", "Explore blogs")}</a>
    <a href="#faq">{t("常见问题", "FAQ")}</a></>;
  return <header className="is-header is-wrap">
    <Wordmark />
    {!children && <nav aria-label={t("页面导航", "Primary navigation")}>{links}</nav>}
    <div className="is-tools">
      {children}
      <Preferences locale={locale} />
      {!children && <>
        <a className="is-login" href="/studio" data-route-transition="none">{t("登录", "Sign in")}<Icon name="external" size={16} /></a>
        <details className="is-pop is-small-nav" data-dismiss-outside="" onKeyDown={closePopOnEscape}>
          <summary className="is-icon" aria-label={t("导航", "Navigation")}><Icon name="menu" size={21} /></summary>
          <div className="is-menu" onClick={event => {
            const details = event.currentTarget.closest("details");
            if (details && (event.target as Element | null)?.closest("a")) details.open = false;
          }}>
            {links}<a href="/studio" data-route-transition="none">{t("登录", "Sign in")}</a>
          </div>
        </details>
      </>}
    </div>
  </header>;
}

export function Footer({ locale }: { locale: Locale }) {
  return <footer className="is-footer is-wrap">
    <Wordmark />
    <a href="#top">{locale.t("回到顶部", "Back to top")}<Icon name="arrow" size={15} /></a>
  </footer>;
}
