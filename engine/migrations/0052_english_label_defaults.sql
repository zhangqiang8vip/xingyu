-- Existing installations record complete filenames. Change defaults only,
-- leaving all user labels and existing keys intact.
ALTER TABLE preview_links ALTER COLUMN label SET DEFAULT 'Review preview';
ALTER TABLE user_e2ee_keys ALTER COLUMN label SET DEFAULT 'Primary private key';
