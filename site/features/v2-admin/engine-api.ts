// Typed client for the Go + PostgreSQL 18 Engine via /api/engine/* proxy

export type EngineSpace = {
  id: string;
  parent_id?: string | null;
  name: string;
  visibility?: string;
  inherit_acl?: boolean;
  created_at?: string;
};

export type EngineDocument = {
  id: string;
  space_id: string;
  slug: string;
  title: string;
  summary: string;
  content_markdown?: string;
  head_version: number;
  created_at?: string;
  updated_at?: string;
};

export type EngineRevision = {
  version: number;
  title?: string;
  summary?: string;
  content_markdown?: string;
  created_at?: string;
};

export type EnginePreviewLink = {
  id: string;
  token: string;
  expires_at?: string;
  created_at?: string;
};

export type EngineOrganization = {
  id: string;
  name: string;
  slug?: string;
  created_at?: string;
};

export type EngineOAuthClient = {
  client_id: string;
  client_name: string;
  redirect_uris?: string[];
  created_at?: string;
};

export type EngineMcpActivity = {
  id: string;
  tool_name: string;
  status: string;
  summary?: string;
  created_at?: string;
};

export type EngineReadyz = {
  pg_version: string;
  current_role: string;
  extensions: string[];
  applied_migrations: string[];
  rls_enabled_tables: number;
  rls_forced_tables: number;
  has_bm25_index: boolean;
  healthy: boolean;
};

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/engine${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const errMsg =
      (data as { error?: string; message?: string })?.error ||
      (data as { message?: string })?.message ||
      `请求失败 (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

// Spaces
export async function engineListSpaces(): Promise<EngineSpace[]> {
  const d = await req<{ spaces?: EngineSpace[] }>("/api/v1/spaces");
  return d.spaces ?? [];
}

export async function engineCreateSpace(body: {
  name: string;
  parent_id?: string | null;
  visibility?: string;
}) {
  return req<EngineSpace>("/api/v1/spaces", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function engineUpdateSpace(
  spaceId: string,
  body: { name?: string; inherit_acl?: boolean },
) {
  return req<EngineSpace>(`/api/v1/spaces/${encodeURIComponent(spaceId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function engineDeleteSpace(spaceId: string) {
  return req<{ ok?: boolean }>(`/api/v1/spaces/${encodeURIComponent(spaceId)}`, {
    method: "DELETE",
  });
}

export async function engineCreateSpaceInvite(spaceId: string, role = "editor") {
  return req<{ token?: string; invite_url?: string }>(
    `/api/v1/spaces/${encodeURIComponent(spaceId)}/invitations`,
    { method: "POST", body: JSON.stringify({ role }) },
  );
}

// Documents
export async function engineListSpaceDocuments(spaceId: string): Promise<EngineDocument[]> {
  const d = await req<{ documents?: EngineDocument[] }>(
    `/api/v1/spaces/${encodeURIComponent(spaceId)}/documents`,
  );
  return d.documents ?? [];
}

export async function engineGetDocument(docId: string): Promise<EngineDocument> {
  const d = await req<{ document?: EngineDocument } & EngineDocument>(
    `/api/v1/documents/${encodeURIComponent(docId)}`,
  );
  return d.document ?? d;
}

export async function engineCreateDocument(body: {
  space_id: string;
  title: string;
  slug: string;
  summary?: string;
  content_markdown: string;
}) {
  const d = await req<{ document?: EngineDocument } & EngineDocument>("/api/v1/documents", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return d.document ?? d;
}

export async function engineUpdateDocument(
  docId: string,
  body: { title?: string; summary?: string; content_markdown?: string },
) {
  const d = await req<{ document?: EngineDocument } & EngineDocument>(
    `/api/v1/documents/${encodeURIComponent(docId)}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
  return d.document ?? d;
}

export async function engineDeleteDocument(docId: string) {
  return req<{ ok?: boolean }>(`/api/v1/documents/${encodeURIComponent(docId)}`, {
    method: "DELETE",
  });
}

export async function enginePublishDocument(docId: string, tags: string[] = []) {
  return req<{ logical_publication_id?: string }>(`/api/v1/documents/${encodeURIComponent(docId)}/publish`, {
    method: "POST",
    body: JSON.stringify({ handle: "xingyu", tags }),
  });
}

export async function engineListRevisions(docId: string): Promise<EngineRevision[]> {
  const d = await req<{ revisions?: EngineRevision[] }>(
    `/api/v1/documents/${encodeURIComponent(docId)}/revisions`,
  );
  return d.revisions ?? [];
}

export async function engineListPreviewLinks(docId: string): Promise<EnginePreviewLink[]> {
  const d = await req<{ links?: EnginePreviewLink[]; preview_links?: EnginePreviewLink[] }>(
    `/api/v1/documents/${encodeURIComponent(docId)}/preview-links`,
  );
  return d.links ?? d.preview_links ?? [];
}

export async function engineCreatePreviewLink(docId: string) {
  return req<EnginePreviewLink>(
    `/api/v1/documents/${encodeURIComponent(docId)}/preview-links`,
    { method: "POST", body: JSON.stringify({ ttl_hours: 72 }) },
  );
}

// Governance: Site, Pages, Categories, Organizations, OAuth/MCP, AI & Diagnostics
export async function engineUpdateSite(body: { title?: string; subtitle?: string }) {
  return req<Record<string, unknown>>("/api/v1/sites/xingyu", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function engineUpdatePage(slug: string, body: { title: string; subtitle?: string; content_markdown: string }) {
  return req<Record<string, unknown>>(`/api/v1/pages/${encodeURIComponent(slug)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function engineListOrganizations(): Promise<EngineOrganization[]> {
  const d = await req<{ organizations?: EngineOrganization[] }>("/api/v1/organizations");
  return d.organizations ?? [];
}

export async function engineCreateOrganization(name: string) {
  return req<EngineOrganization>("/api/v1/organizations", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function engineListOAuthClients(): Promise<EngineOAuthClient[]> {
  const d = await req<{ clients?: EngineOAuthClient[] }>("/api/v1/oauth/clients");
  return d.clients ?? [];
}

export async function engineListMcpActivity(): Promise<EngineMcpActivity[]> {
  const d = await req<{ activities?: EngineMcpActivity[]; items?: EngineMcpActivity[] }>(
    "/api/v1/mcp/activity",
  );
  return d.activities ?? d.items ?? [];
}

export async function engineGetAIConfig() {
  return req<{ config?: Record<string, unknown> } & Record<string, unknown>>("/api/v1/admin/ask-config");
}

export async function engineUpdateAIConfig(body: Record<string, unknown>) {
  return req<Record<string, unknown>>("/api/v1/admin/ask-config", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function engineGetReadyz(): Promise<EngineReadyz> {
  return req<EngineReadyz>("/readyz");
}
