import { cookies } from "next/headers";
import { goFetchJson, isGoEngineEnabled } from "@/db/go-engine";
import { preferredLanguage } from "@/features/islands/server";
import Account from "@/features/islands/account";
import Studio from "@/features/islands/studio";
import type { PageSearchParams } from "@/app/content-utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "创作工作台", robots: { index:false, follow:false } };

type Identity = {
  ActorID?:string; user_id?:string; display_name?:string; email?:string; handle?:string;
  avatar_url?:string; avatar_seed?:string; role?:string;
  Scopes?:Record<string,boolean>;
};

export default async function StudioPage({ searchParams }: { searchParams: PageSearchParams }) {
  const [query, language, jar] = await Promise.all([searchParams,preferredLanguage(),cookies()]);
  const demo = query.demo === "1";
  const view = typeof query.view === "string" ? query.view : "home";
  const enabled = isGoEngineEnabled();
  const token = jar.get("xingyu_session")?.value;
  const authHeaders = token ? { headers: { Cookie: "xingyu_session=" + encodeURIComponent(token) } } : undefined;

  let identity: Identity | null = null;
  let initialHome: { spaces?: unknown[]; templates?: unknown[] } | null = null;
  let initialRoomOverview: unknown = null;

  if (!demo && enabled && token && authHeaders) {
    if (view === "home") {
      const [me, sp, tpl] = await Promise.all([
        goFetchJson<Identity>("/api/v1/me", authHeaders),
        goFetchJson<{ spaces?: unknown[] }>("/api/v1/spaces", authHeaders),
        goFetchJson<{ templates?: unknown[] }>("/api/v1/templates", authHeaders),
      ]);
      identity = me;
      if (sp?.spaces || tpl?.templates) {
        initialHome = { spaces: sp?.spaces ?? [], templates: tpl?.templates ?? [] };
      }
    } else if (view === "rooms") {
      const [me, ov] = await Promise.all([
        goFetchJson<Identity>("/api/v1/me", authHeaders),
        goFetchJson<unknown>("/api/v1/war-room/overview", authHeaders),
      ]);
      identity = me;
      initialRoomOverview = ov;
    } else {
      identity = await goFetchJson<Identity>("/api/v1/me", authHeaders);
    }
  }

  const id = identity?.ActorID || identity?.user_id;
  if (!demo && !id) {
    const mode = typeof query.mode === "string" && ["register","forgot-password","reset-password"].includes(query.mode) ? query.mode : "login";
    return <Account language={language} initial={mode} unavailable={!enabled} />;
  }
  const account = id && identity ? {
    id, name:identity.display_name || identity.email?.split("@")[0] || (language === "zh" ? "创作者" : "Writer"),
    email:identity.email || "", handle:identity.handle || "",
    avatar_url:identity.avatar_url || "", avatar_seed:identity.avatar_seed || "",
    role: identity.role || (identity.Scopes?.["admin:manage"] ? "admin" : "member"),
  } : null;
  return <Studio account={account} demo={demo} language={language} view={view} initialHome={initialHome} initialRoomOverview={initialRoomOverview} />;
}
