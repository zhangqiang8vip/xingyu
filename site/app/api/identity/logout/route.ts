import { logoutIdentity } from "@/server/auth/identity";
import { isGoEngineEnabled } from "@/db/go-engine";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return Response.json({ error: "无效请求来源" }, { status: 403 });
  await logoutIdentity();
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (isGoEngineEnabled()) {
    headers.append("Set-Cookie", "xingyu_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  }
  return Response.json({ ok: true }, { headers });
}
