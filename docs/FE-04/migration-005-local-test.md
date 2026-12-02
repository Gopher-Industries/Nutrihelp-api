# Migration 005: local verification on a disposable database

Run on 2026-12-03 before applying to the shared Supabase database, as asked in review.

**Result: the migration applies, and an assessment can be saved and retrieved. 21/21 checks passed on PostgreSQL 17.12 and 19.0** (throwaway local servers, no Supabase connection).

## How it was set up

`scripts/verify-migration-005.js` builds a baseline that mirrors the parts of the existing Supabase schema the migrations depend on:
- `public.users` with `user_id BIGINT` primary key, `contact_number` and `address`
- `upload_logs` and `user_preference_states`
- the `anon`, `authenticated` and `service_role` roles, with Supabase's default table grants

It then applies 001-004, applies 005 twice, and runs the real FE-04 service, repository and CS-17 encryption against the table. The script refuses to run against a Supabase host.

To repeat it against any disposable Postgres:

```bash
npm i --no-save pg
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres node scripts/verify-migration-005.js
```

## Results

```
PASS  baseline schema + migrations 001-004 applied
PASS  migration 005 applies
PASS  migration 005 is idempotent (applied twice)
PASS  table has the expected 13 columns  (id, user_id, overall_score, wellness_band, risk_level, ai_model_used, engine_version, encrypted_payload, encryption_iv, encryption_auth_tag, encryption_key_version, encrypted_at, created_at)
PASS  foreign key to users(user_id) exists  (FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE)
PASS  foreign key is ON DELETE CASCADE
PASS  row level security enabled
PASS  history index (user_id, created_at DESC) exists
PASS  assessment saved (persisted: true, id returned)  (uuid)
PASS  second assessment saved and compared with the first
PASS  history lists both, newest first  (count 2)
PASS  read back by id decrypts the full assessment
PASS  latest returns the newest assessment
PASS  row stores answers only as ciphertext
PASS  plain columns hold only score, band, risk, flags
PASS  another user cannot read it (404)
PASS  anon role sees 0 rows  (0 rows)
PASS  delete by owner works
PASS  deleting the user cascades to their assessments  (0 left)
PASS  005 fails loudly when public.users.user_id is missing  (Migration 005: public.users.user_id not found; cannot add ON DELETE CASCADE foreign key for health_assessments)
PASS  nothing is left half-created after the failure
21/21 checks passed
```

## Testing against our real schema

The run above uses a rebuilt baseline. To test against the actual shared-database schema without touching it, someone with database access can restore a **schema-only** dump (no data) into a disposable local database and run the script in existing-schema mode:

```bash
pg_dump --schema-only --no-owner --no-privileges -n public "$SUPABASE_DB_URL" > schema.sql
createdb nutrihelp_schema_test
psql nutrihelp_schema_test -f schema.sql
npm i --no-save pg
USE_EXISTING_SCHEMA=1 DATABASE_URL=postgres://localhost/nutrihelp_schema_test node scripts/verify-migration-005.js
```

`pg_dump --schema-only` only reads table definitions. In this mode the script skips the baseline and the destructive negative check, creates two throwaway users (filling any required columns), and runs the same 19 save, retrieve, cascade and RLS checks. A dry run against a stricter users table (integer `user_id`, several NOT NULL columns) passed 19/19.

## Notes

- The baseline is a reconstruction, not a dump of production. Before running on the shared database, confirm `public.users.user_id` exists and is the primary key (or unique). If it is missing, 005 now stops with an error and creates nothing.
- 005 runs inside its own `BEGIN` / `COMMIT`, so a failure rolls back the whole migration.
- The service role bypasses RLS (as in Supabase). The `anon` role sees no rows because RLS is on and there are no policies.
