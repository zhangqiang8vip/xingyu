import { getSiteSettings } from "@/db/queries";
import { isAdminRequest, unauthorized } from "@/server/auth/admin-auth";
import { updateSiteSettings } from "@/db/site-content";
import { identityFromRequest } from "@/server/auth/identity-session";
import { goEngineBaseUrl, goEngineHandle, isGoEngineEnabled } from "@/db/go-engine";

export async function GET(request: Request) {
  if (!(await isAdminRequest(request)) && !(await identityFromRequest(request))) return unauthorized();
  return Response.json({ settings: await getSiteSettings() }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request) {
  if (!(await isAdminRequest(request))) return unauthorized();
  const payload = await request.json() as Record<string, unknown>;
  if (isGoEngineEnabled()) {
    const cookie = request.headers.get("cookie") || "";
    await fetch(`${goEngineBaseUrl()}/api/v1/sites/${encodeURIComponent(goEngineHandle())}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({
        title: typeof payload.brandName === "string" ? payload.brandName : undefined,
        subtitle: typeof payload.description === "string" ? payload.description : undefined,
      }),
    }).catch(() => {});
    return Response.json({ settings: await getSiteSettings() });
  }
  return Response.json({ settings: await updateSiteSettings(payload) });
}
