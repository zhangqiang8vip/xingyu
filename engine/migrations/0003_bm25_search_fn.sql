-- XINGYU v2.0: Tenant-verified SECURITY DEFINER BM25 search function
-- Allows xingyu_app (subject to FORCE RLS) to execute native ParadeDB Custom Scan (idx_chunks_bm25)
-- while strictly enforcing app.current_tenant_id == p_tenant_id and explicit readable space_ids.

CREATE OR REPLACE FUNCTION search_chunks_bm25(
    p_tenant_id    UUID,
    p_space_ids    UUID[],
    p_query_tokens TEXT,
    p_limit        INTEGER DEFAULT 40
)
RETURNS TABLE (
    chunk_id    UUID,
    document_id UUID,
    space_id    UUID,
    block_id    TEXT,
    title       TEXT,
    ast_path    TEXT,
    start_line  INTEGER,
    end_line    INTEGER,
    raw_content TEXT,
    score       REAL
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, paradedb
AS $$
DECLARE
    v_ctx_tenant UUID;
BEGIN
    -- Fail-closed tenant context check: caller MUST have SET LOCAL app.current_tenant_id = p_tenant_id
    v_ctx_tenant := NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
    IF v_ctx_tenant IS NULL OR v_ctx_tenant != p_tenant_id THEN
        RETURN;
    END IF;
    IF p_space_ids IS NULL OR array_length(p_space_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH bm25_hits AS (
        SELECT c.id, paradedb.score(c.id) AS bm25_score
        FROM public.document_chunks c
        WHERE c.search_tokens @@@ p_query_tokens
        ORDER BY bm25_score DESC
        LIMIT 200
    )
    SELECT c.id, c.document_id, c.space_id, c.block_id, d.title, c.ast_path,
           c.start_line, c.end_line, c.raw_content, b.bm25_score::real
    FROM bm25_hits b
    JOIN public.document_chunks c ON c.id = b.id
    JOIN public.documents d ON d.id = c.document_id
    WHERE c.tenant_id = p_tenant_id
      AND d.tenant_id = p_tenant_id
      AND c.is_public_snapshot = FALSE
      AND c.space_id = ANY(p_space_ids)
      AND d.lifecycle_status = 'active'
      AND d.deleted_at IS NULL
    ORDER BY b.bm25_score DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 100);
END;
$$;

GRANT EXECUTE ON FUNCTION search_chunks_bm25(UUID, UUID[], TEXT, INTEGER) TO xingyu_app;
