-- Temporary email + password sign-in for non-production (AUTH_MODE=password). Additive and idempotent.
-- Run manually after approval; the backend never creates this table, it only checks it exists at start-up.
-- Run it connected as the application login (DB_USER, e.g. cs_esi_shrd_nonprod) so it owns the table like the other Workbench tables.
-- Removal once Okta is live: DROP TABLE workbench_user_credentials; (no other table is changed).
BEGIN;

CREATE TABLE IF NOT EXISTS workbench_user_credentials (
  user_id INTEGER PRIMARY KEY REFERENCES workbench_users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT true,
  password_updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE workbench_user_credentials IS 'Temporary non-production password sign-in (scrypt hashes). Drop when Okta is enabled.';

-- Sign-in and provisioning look users up by exact, case-insensitive email.
CREATE INDEX IF NOT EXISTS workbench_users_lower_email_idx ON workbench_users (lower(email));

COMMIT;
