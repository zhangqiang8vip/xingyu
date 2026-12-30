-- Precompute public list fields and add covering keyset/tag indexes for public blog reads.

ALTER TABLE publications
    ADD COLUMN IF NOT EXISTS cover_image TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS reading_minutes INT NOT NULL DEFAULT 1;

UPDATE publications
SET
    cover_image = COALESCE(
        NULLIF(substring(snapshot_markdown FROM '!\[[^]]*\]\(((?:https?://|/)[^)[:space:]]+)\)'), ''),
        NULLIF(substring(snapshot_markdown FROM '(?i)<img[^>]+src=["'']((?:https?://|/)[^"''[:space:]]+)["'']'), ''),
        ''
    ),
    reading_minutes = GREATEST(1, (char_length(btrim(snapshot_markdown)) + 449) / 450)
WHERE is_current = TRUE AND withdrawn_at IS NULL AND (cover_image = '' OR reading_minutes <= 1);

CREATE INDEX IF NOT EXISTS idx_pub_site_public_keyset
    ON publications (site_id, published_at DESC, id DESC)
    WHERE is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pub_site_public_tags
    ON publications USING GIN (tags_snapshot)
    WHERE is_current = TRUE AND visibility = 'public' AND withdrawn_at IS NULL;
