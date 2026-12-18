# Going live

The steps to take the operator from the local stack to a real restaurant: a hosted database with backups, and a signed installer on the tills. Do them in order. Each step says who does it: **Owner** steps need an account, a payment or a decision; **Repo** steps are already built and only need running.

The detail behind each area: `HANDOFF.md` (pre-launch list), `docs/RELEASING.md` (installer and releases), `docs/SPEC.md` (schema contract).

## 1. Accounts (Owner)

- [ ] **Supabase project** in the Kagu organisation, on the **Pro** plan. The Free plan has no backups and pauses idle projects, so it can't hold a restaurant's money. Pick the region closest to the restaurant. Note the project ref, the database password, and the **session pooler** connection string (Project > Connect).
- [ ] **Point-in-time recovery** add-on (optional, paid). Without it Supabase keeps one backup a day for 7 days, so up to a day of sales could be lost. With it, any moment can be restored.
- [ ] **Code-signing certificate** for Windows, **in the restaurant's name**. Windows shows the certificate's company name as the publisher when the installer runs and when it updates, so the tills show the restaurant, not Kagu. The restaurant's registered company buys it, and the certificate authority checks that company's registration papers. Before paying, confirm the authority can validate a company registered where the restaurant is. The release workflow supports three routes (`docs/RELEASING.md`):
  - **SSL.com eSigner** (OV or EV, cloud signing, available to companies outside the US). The route is built and tested in `scripts/sign-win.cjs`. The eSigner account is the restaurant's; its four sign-in values go into the `release` environment, so Kagu can cut releases without holding the certificate itself.
  - **Azure Trusted Signing**, only if the restaurant's company is eligible.
  - **PFX file**: new certificates are issued on hardware tokens only, so this route mostly applies to old certificates.
  `WIN_SIGN_PUBLISHER_NAME` must be the certificate's subject name (CN) exactly as issued, the restaurant's legal company name, which may differ from "Lilan". When the certificate is renewed under a new name, list both names, comma-separated, so tills already installed still accept updates.
- [ ] **A bucket for off-site backups** in any S3-compatible storage (Cloudflare R2, Backblaze B2 or AWS S3), with a lifecycle rule that deletes files after 30 days, and an access key that can only write to that bucket.
- [ ] **A backup key pair.** On your Mac: `brew install age && age-keygen -o ~/lilan-backup-key.txt`. The line starting `age1` is the public key (it goes into GitHub). The file is the private key: keep it in your password manager and one offline copy. Without it no backup can be read, by anyone.
- [ ] **The releases repo**: create the public repo named in `brand.config.json` (`KaguSoftware/restaurant-operator-releases`), empty. The tills download updates from it. Make a fine-grained token with contents write on that repo only (`RELEASES_GH_TOKEN`).

## 2. Project settings (Owner, Supabase dashboard)

`config.toml` only configures the local stack; none of it carries over. Set:

- [ ] API > Exposed schemas: add `app` (keep `public`). Every write in the app goes through it.
- [ ] Authentication > Sign In / Providers: **Allow new users to sign up** off; **anonymous sign-ins** off; email confirmations off (staff logins are created confirmed by `staff-admin`).
- [ ] Authentication > Sessions / JWT: access token expiry **3600** seconds; **refresh token rotation** on, reuse interval 10 seconds.
- [ ] Authentication > Passwords: minimum length **8** or more.
- [ ] Authentication > Rate limits: keep the defaults or lower.
- [ ] Realtime > Settings: turn **public access off** (private channels only).
- [ ] Database > Extensions: `pg_cron` on. The migrations enable it and schedule the nightly housekeeping; this is the fallback if that's refused.

`check:hosted` (step 5) reads these back and fails on any that are wrong, except Realtime and rate limits.

## 3. GitHub environments (Owner, repo Settings > Environments)

- [ ] **`production`**, with yourself as a required reviewer, so every deploy waits for your click.
  - Secrets: `SUPABASE_DB_URL` (session pooler string with the password), `SUPABASE_ACCESS_TOKEN` (supabase.com > Account > Access tokens).
  - Variable: `SUPABASE_PROJECT_REF`.
- [ ] **`backup`**, **without** required reviewers (the nightly run would wait forever).
  - Secrets: `SUPABASE_DB_URL`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`.
  - Variables: `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_AGE_RECIPIENT` (the `age1...` public key).
- [ ] **`release`**: as `docs/RELEASING.md` says (tag ruleset, required reviewers, signing secrets). The app's own connection: `OPERATOR_SUPABASE_URL` and `OPERATOR_SUPABASE_ANON_KEY` (Project > API; the **anon** key, never the service-role key).

## 4. Deploy the database (Repo, you approve)

- [ ] Actions > **db-deploy** > Run workflow on `main`, with **apply** off. It waits for CI to be green on that commit, then lists the migrations it would apply. Nothing changes.
- [ ] Run it again with **apply** on. It applies every migration (never `seed.sql`), deploys the `staff-admin` edge function, and runs the hosted checks.

Later schema changes go the same way: merge to `main`, wait for CI, run db-deploy.

## 5. The venue and its owner (Owner)

A hosted database starts with no venue and nobody who can sign in.

- [ ] Authentication > Users > Add user > Create new user: the owner's email and a strong password, with **Auto Confirm User** ticked.
- [ ] From the repo on your Mac (needs `psql`: `brew install libpq && brew link --force libpq`):
  ```bash
  psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
    -v venue_name='Lilan' -v owner_email='OWNER_EMAIL' -v owner_name='OWNER_NAME' -v owner_pin='PIN' \
    -f packages/db/supabase/bootstrap-venue.sql
  ```
  It refuses if a venue already exists, so it can't run twice by mistake.
- [ ] Check everything:
  ```bash
  DB_URL="$SUPABASE_DB_URL" SUPABASE_ACCESS_TOKEN=... SUPABASE_PROJECT_REF=... pnpm --filter @rop/db check:hosted
  ```
  Every line should read PASS.
- [ ] Sign in to the app as the owner and set up the rest there: staff (Manage > Staff), tax groups, menu, floor, receipt text.

## 6. Backups and a restore drill (Repo, then Owner)

- [ ] Actions > **db-backup** > Run workflow. It dumps the database the way Supabase documents for moving projects (roles, schema, data), encrypts it with the public key on the runner, and uploads it to the bucket. It then runs every night at 04:00 Baghdad time. The repo is public, so a backup never goes into an Actions artifact or the log.
- [ ] **Restore drill**, before opening and every few months: make a spare Free project, download the newest backup from the bucket, and run
  ```bash
  packages/db/scripts/restore-drill.sh lilan-db-....tar.gz.age ~/lilan-backup-key.txt "SPARE_DB_URL" "$SUPABASE_DB_URL"
  ```
  It refuses any database that already has the app's tables, restores in one transaction, re-schedules the housekeeping job and prints the row counts beside the live ones. Then delete the spare project.
- Menu photos live in Supabase Storage and aren't in the dump. Keep the originals.
- If the live project is ever lost, the same script restores into the new project. Then record the migrations as applied so db-deploy doesn't re-run them: `supabase migration repair --status applied <every version in supabase/migrations>`.

## 7. The signed installer (Owner sets secrets, Repo builds)

- [ ] Signing secrets and `WIN_SIGN_PUBLISHER_NAME` (the restaurant's company name exactly as on the certificate) in the `release` environment (`docs/RELEASING.md`).
- [ ] `RELEASES_GH_TOKEN` in `release`.
- [ ] `OPERATOR_MENU_URL` variable in `release`, once the guest menu site has its final address (step 9). Until then a release can't print table QR cards, and the release run shows a warning.
- [ ] Tag a green `main` commit: `git tag operator-v1.0.0 && git push origin operator-v1.0.0`. Approve the `release` prompts. The installer appears in the releases repo, and every installed till updates from there.

## 8. The tills (Owner, on site)

- [ ] Install the signed installer on each till. The first run asks for the station name and the printer's address, and saves them.
- [ ] Print a test receipt on each printer (ESC/POS, network port 9100).
- [ ] Lock each till PC to the app (Windows Assigned Access or a kiosk policy). The app's own kiosk exit is trusted from the till.
- [ ] Sign in with each role once, ring up a test order, pay it, refund it, and close the business day.

## 9. Guest QR menu (only if it's used at opening)

Follow the "Guest QR menu" list in `HANDOFF.md`: host `apps/menu`, rate limiting in front of it, and **choose the final domain before printing any card**.

## 10. Still open after go-live

- Error tracking and uptime alerts (none yet).
- A written procedure for internet outages. The tills keep the floor, menu and sign-in readable offline for 24 hours, but orders and payments still need the connection.
