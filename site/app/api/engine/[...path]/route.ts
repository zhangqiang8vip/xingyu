import { goEngineBaseUrl } from "@/db/go-engine";

async function proxyToGoEngine(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const incomingUrl = new URL(request.url);
  const targetPath = "/" + path.map((seg) => encodeURIComponent(seg)).join("/");
  const targetUrl = `${goEngineBaseUrl()}${targetPath}${incomingUrl.search}`;

  const forwardHeaders = new Headers();
  const contentType = request.headers.get("content-type");
  if (contentType) forwardHeaders.set("Content-Type", contentType);
  const accept = request.headers.get("accept");
  if (accept) forwardHeaders.set("Accept", accept);
  const cookie = request.headers.get("cookie");
  if (cookie) forwardHeaders.set("Cookie", cookie);
  const auth = request.headers.get("authorization");
  if (auth) forwardHeaders.set("Authorization", auth);
  const e2eeKey = request.headers.get("x-xingyu-e2ee-key");
  if (e2eeKey) forwardHeaders.set("X-Xingyu-E2EE-Key", e2eeKey);

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers: forwardHeaders,
      body: hasBody && body && body.byteLength > 0 ? body : undefined,
      cache: "no-store",
    });

    const outHeaders = new Headers();
    const outCt = upstream.headers.get("content-type");
    if (outCt) outHeaders.set("Content-Type", outCt);

    const setCookie = upstream.headers.get("set-cookie");
    if (setCookie) outHeaders.append("Set-Cookie", setCookie);

    if (outCt?.includes("text/event-stream")) {
      outHeaders.set("Cache-Control", "no-cache, no-transform");
      outHeaders.set("X-Accel-Buffering", "no");
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    }

    outHeaders.set("Cache-Control", "no-store");
    const payload = await upstream.arrayBuffer();
    return new Response(payload, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch {
    return Response.json(
      { error: "Backend engine service is temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = proxyToGoEngine;
export const POST = proxyToGoEngine;
export const PUT = proxyToGoEngine;
export const PATCH = proxyToGoEngine;
export const DELETE = proxyToGoEngine;
