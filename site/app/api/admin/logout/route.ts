import { logoutIdentity } from "@/server/auth/identity";
import { clearLocalAdminSession } from "@/server/auth/admin-auth";
import { isGoEngineEnabled } from "@/db/go-engine";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "请求来源无效" }, { status: 403 });
  if (!isGoEngineEnabled()) await clearLocalAdminSession();
  await logoutIdentity();
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (isGoEngineEnabled()) {
    headers.append("Set-Cookie", "xingyu_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  }
  return Response.json({ ok: true }, { headers });
}
