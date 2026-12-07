# Supabase Data API

**Current state:** the Data API is disabled in production (confirmed by the owner in the dashboard). Keep it off.

SQRATCH does not need it: application data goes through Prisma over a direct PostgreSQL connection (`src/lib/prisma.ts`), authentication is NextAuth, and file storage uses the separate Storage API with the service-role key (`src/lib/storage-upload.ts`). No anon key or Supabase client SDK is used.

**Before ever enabling it:** the application tables were created with default grants to `anon` and `authenticated` and with row-level security off, so anyone holding the public anon key could read or write them. Review and revoke those grants (including default privileges for future tables) and enable RLS first. These read-only queries show the state:

```sql
SELECT table_name, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
ORDER BY table_name, grantee;
SELECT relname, relrowsecurity FROM pg_class
WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname;
```

**Edge function:** an earlier version of `supabase/functions/sendInviteEmail` logged `CRON_SECRET`. The source no longer does. If that function was ever deployed, redeploy or delete it and rotate the secret.
