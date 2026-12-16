import { getCategories } from "@/db/queries";
import { isAdminRequest, unauthorized } from "@/server/auth/admin-auth";
import { CategoryServiceError, createCategory } from "@/db/categories";
import { identityFromRequest } from "@/server/auth/identity-session";
import { goEngineBaseUrl, isGoEngineEnabled } from "@/db/go-engine";

export async function GET(request: Request) {
  if (!(await isAdminRequest(request)) && !(await identityFromRequest(request))) return unauthorized();
  return Response.json({ categories: await getCategories() });
}

export async function POST(request: Request) {
  if (!(await isAdminRequest(request))) return unauthorized();
  const payload = await request.json() as { name?: string; slug?: string; color?: string };
  if (isGoEngineEnabled()) {
    const cookie = request.headers.get("cookie") || "";
    const res = await fetch(`${goEngineBaseUrl()}/api/v1/categories`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({
        name: payload.name || "",
        slug: payload.slug || "",
        color: payload.color || "#0071e3",
      }),
    });
    if (!res.ok) return Response.json({ error: "分类创建失败" }, { status: res.status });
    return Response.json({ category: await res.json() }, { status: 201 });
  }
  try {
    return Response.json({ category: await createCategory(payload) }, { status: 201 });
  } catch (error) {
    if (error instanceof CategoryServiceError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "分类创建失败" }, { status: 500 });
  }
}
