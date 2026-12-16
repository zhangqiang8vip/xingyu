import { cookies } from "next/headers";
import { goFetchJson, isGoEngineEnabled } from "@/db/go-engine";
import { preferredLanguage } from "@/features/islands/server";
import Account from "@/features/islands/account";
import Studio from "@/features/islands/studio";
import type { PageSearchParams } from "@/app/content-utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "创作工作台", robots: { index:false, follow:false } };

type Identity = {
  ActorID?:string; user_id?:string; display_name?:string; email?:string; role?:string;
  Scopes?:Record<string,boolean>;
};

export default async function StudioPage({ searchParams }: { searchParams: PageSearchParams }) {
  const [query, language, jar] = await Promise.all([searchParams,preferredLanguage(),cookies()]);
  const demo = query.demo === "1";
  const view = typeof query.view === "string" ? query.view : "home";
  const enabled = isGoEngineEnabled();
  const token = jar.get("xingyu_session")?.value;
  const identity = !demo && enabled && token ? await goFetchJson<Identity>("/api/v1/me", {
    headers: { Cookie: "xingyu_session=" + encodeURIComponent(token) },
  }) : null;
  const id = identity?.ActorID || identity?.user_id;
  if (!demo && !id) {
    const mode = typeof query.mode === "string" && ["register","forgot-password","reset-password"].includes(query.mode) ? query.mode : "login";
    return <Account language={language} initial={mode} unavailable={!enabled} />;
  }
  const account = id && identity ? {
    id, name:identity.display_name || identity.email?.split("@")[0] || (language === "zh" ? "创作者" : "Writer"),
    email:identity.email || "", role: identity.role || (identity.Scopes?.["admin:manage"] ? "admin" : "member"),
  } : null;
  return <Studio account={account} demo={demo} language={language} view={view} />;
}
