"use client";

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import type { Language } from "./publication";
import { useLanguage } from "./chrome";
import { studioUrl, type StudioProps, type StudioUser } from "./studio-kit";
import { Sidebar, Topbar, viewTitle } from "./studio-navigation";
import { CommandPalette } from "./studio-command";
import { StudioReader } from "./studio-reader";
import Home from "./studio-home";
import "./studio.css";
import "./studio-pages.css";

const Writing = lazy(() => import("./writing"));
const Community = lazy(() => import("./community"));
const Tools = lazy(() => import("./tools"));
const Search = lazy(() => import("./studio-search"));
const Templates = lazy(() => import("./studio-templates"));
const Reviews = lazy(() => import("./studio-reviews"));
const Rooms = lazy(() => import("./rooms"));
const Health = lazy(() => import("./studio-health"));
const subscribe = () => () => {};

function Content(props: StudioProps) {
  const { view } = props;
  if (view === "library" || view === "editor" || view === "publish") return <Writing {...props} />;
  if (view === "settings" || view === "notifications" || view === "team") return <Community {...props} />;
  if (view === "assets" || view === "ask" || view === "connections") return <Tools {...props} />;
  if (view === "rooms") return <Rooms {...props} />;
  if (view === "health") return <Health {...props} />;
  if (view === "templates") return <Templates {...props} />;
  if (view === "search") return <Search {...props} />;
  if (view === "reviews") return <Reviews {...props} />;
  return <Home {...props} />;
}

export default function Studio({ demo, language, view, account }: {
  demo:boolean; language:Language; view:string; account:StudioUser | null;
}) {
  const locale = useLanguage(language);
  const { t } = locale;
  const user = account ?? { name: t("林屿","Lin Yu"), email:"", role:"admin", id:"demo" };
  const props = { user, demo, view, locale };
  const [open,setOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [readDocId, setReadDocId] = useState("");
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const title = viewTitle(view,locale);
  useEffect(() => {
    document.title = title + " · " + t("星屿","Xingyu");
    function handleKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.defaultPrevented) {
        e.preventDefault();
        setCmdOpen(prev => !prev);
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") setOpen(false);
    }
    function handleRead(e: Event) {
      const id = (e as CustomEvent<string>).detail;
      if (id) setReadDocId(id);
    }
    const wide = matchMedia("(min-width:901px)");
    const close = () => setOpen(false);
    wide.addEventListener("change",close);
    document.addEventListener("keydown",handleKey);
    window.addEventListener("xingyu:read-doc", handleRead);
    return () => {
      document.removeEventListener("keydown",handleKey);
      wide.removeEventListener("change",close);
      window.removeEventListener("xingyu:read-doc", handleRead);
    };
  }, [demo,title,t,view]);
  const loading = <div className="st-muted" role="status">{t("正在打开…","Opening…")}</div>;
  return <div className={"is-shell st-shell" + (open ? " st-open" : "")} lang={locale.lang}>
    {open && <button className="st-scrim st-mobile" aria-label={t("关闭导航","Close navigation")} onClick={() => setOpen(false)}/>}
    <Sidebar {...props} close={() => setOpen(false)} />
    <div className="st-main" inert={open}>
      <Topbar {...props} open={() => setOpen(true)} openCommand={() => setCmdOpen(true)} />
      <main className="st-page" data-view={view}>
        <Suspense fallback={loading}>{mounted ? <Content {...props} /> : loading}</Suspense>
      </main>
    </div>
    {cmdOpen && <CommandPalette demo={demo} locale={locale} close={() => setCmdOpen(false)} onReadDoc={id => setReadDocId(id)} />}
    {readDocId && <StudioReader docId={readDocId} demo={demo} locale={locale} close={() => setReadDocId("")} />}
  </div>;
}
