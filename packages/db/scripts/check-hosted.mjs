#!/usr/bin/env node
/**
 * check-hosted: is the hosted Supabase project set up the way the app needs?
 *
 * Read-only. It never changes the project.
 *
 * Database (always, needs DB_URL: the hosted connection string with its password):
 *   FAIL  a migration in supabase/migrations is not applied, or the project has
 *         one this repo does not know (someone changed the database by hand);
 *   FAIL  demo data from seed.sql is present (seed is local development only);
 *   FAIL  pg_cron is missing or the nightly 'rop-purge-housekeeping' job is not scheduled;
 *   FAIL  more than one venue (the app is single-venue for now);
 *   WARN  no venue or no active owner with a PIN yet (run supabase/bootstrap-venue.sql).
 *
 * Project settings (only when SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF are set;
 * the Management API, read only). These live in the dashboard, not in migrations,
 * and config.toml does not carry over to a hosted project:
 *   FAIL  sign-ups on, anonymous sign-ins on, JWT expiry over an hour, refresh-token
 *         rotation off, minimum password length under 8 (staff-admin's minimum);
 *   FAIL  the `app` schema not exposed by the API (every client write goes through it).
 *
 * Usage: DB_URL=postgres://... [SUPABASE_ACCESS_TOKEN=... SUPABASE_PROJECT_REF=...] \
 *        node scripts/check-hosted.mjs
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const MIGRATIONS = path.resolve(import.meta.dirname, '../supabase/migrations');
const DEMO_VENUE = '00000000-0000-4000-8000-000000000001';
const CRON_JOB = 'rop-purge-housekeeping';

const results = [];
const pass = (msg) => results.push(['PASS', msg]);
const warn = (msg) => results.push(['WARN', msg]);
const fail = (msg) => results.push(['FAIL', msg]);
const check = (ok, good, bad) => (ok ? pass(good) : fail(bad));

const dbUrl = process.env.DB_URL;
if (!dbUrl) {
  console.error('DB_URL is not set. Use the hosted connection string (Project > Connect), with its password.');
  process.exit(2);
}

async function checkDatabase() {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    const q = async (sql) => (await client.query(sql)).rows;

    const local = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => f.split('_')[0])
      .sort();
    const applied = (await q('select version from supabase_migrations.schema_migrations order by version')).map(
      (r) => r.version,
    );
    const missing = local.filter((v) => !applied.includes(v));
    const unknown = applied.filter((v) => !local.includes(v));
    check(missing.length === 0, `all ${local.length} migrations applied`, `not applied: ${missing.join(', ')}`);
    check(
      unknown.length === 0,
      'no migrations from outside this repo',
      `applied but not in this repo: ${unknown.join(', ')}`,
    );

    const [demo] = await q(
      `select (select count(*) from auth.users where email like '%@demo.local')::int as users,
              (select count(*) from public.venues where id = '${DEMO_VENUE}')::int as venue`,
    );
    check(demo.users === 0 && demo.venue === 0, 'no demo data from seed.sql', 'demo data from seed.sql is present');

    const [cron] = await q(`select exists (select 1 from pg_extension where extname = 'pg_cron') as on`);
    if (!cron.on) {
      fail('pg_cron is not enabled (Database > Extensions), so the nightly housekeeping never runs');
    } else {
      const jobs = await q(`select active from cron.job where jobname = '${CRON_JOB}'`);
      check(
        jobs.length === 1 && jobs[0].active,
        `pg_cron job ${CRON_JOB} is scheduled`,
        `pg_cron job ${CRON_JOB} is missing or inactive (see migration 0123's header)`,
      );
    }

    const [venues] = await q('select count(*)::int as n from public.venues');
    const [owners] = await q(
      `select count(*)::int as n from public.staff where role = 'owner' and is_active and pin_hash is not null`,
    );
    if (venues.n > 1) fail(`${venues.n} venues; the app expects exactly one`);
    else if (venues.n === 0) warn('no venue yet: run supabase/bootstrap-venue.sql (docs/GO-LIVE.md)');
    else pass('one venue');
    if (venues.n === 1) {
      if (owners.n === 0) warn('no active owner with a PIN yet');
      else pass(`${owners.n} active owner(s) with a PIN`);
    }
  } finally {
    await client.end();
  }
}

async function management(pathname) {
  const ref = process.env.SUPABASE_PROJECT_REF;
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}${pathname}`, {
    headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}` },
  });
  if (!res.ok) throw new Error(`Management API ${pathname}: HTTP ${res.status}`);
  return res.json();
}

async function checkSettings() {
  if (!process.env.SUPABASE_ACCESS_TOKEN || !process.env.SUPABASE_PROJECT_REF) {
    warn('project settings not checked (set SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF)');
    return;
  }
  const auth = await management('/config/auth');
  check(auth.disable_signup === true, 'sign-ups are off', 'sign-ups are ON: anyone could create a login');
  check(
    auth.external_anonymous_users_enabled !== true,
    'anonymous sign-ins are off',
    'anonymous sign-ins are ON',
  );
  check(
    typeof auth.jwt_exp === 'number' && auth.jwt_exp <= 3600,
    `JWT expiry ${auth.jwt_exp}s`,
    `JWT expiry is ${auth.jwt_exp}s; keep it at 3600 or less`,
  );
  check(
    auth.refresh_token_rotation_enabled === true,
    'refresh-token rotation is on',
    'refresh-token rotation is OFF',
  );
  check(
    typeof auth.password_min_length === 'number' && auth.password_min_length >= 8,
    `minimum password length ${auth.password_min_length}`,
    `minimum password length is ${auth.password_min_length}; set it to 8 or more`,
  );

  const rest = await management('/postgrest');
  const schemas = String(rest.db_schema ?? '')
    .split(',')
    .map((s) => s.trim());
  check(
    schemas.includes('app'),
    'the app schema is exposed by the API',
    `the app schema is NOT exposed (API settings > Exposed schemas: ${schemas.join(', ')})`,
  );
}

try {
  await checkDatabase();
  await checkSettings();
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

for (const [level, msg] of results) console.log(`${level}  ${msg}`);
const failed = results.filter(([level]) => level === 'FAIL').length;
console.log(failed === 0 ? '\nHosted project checks passed.' : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
