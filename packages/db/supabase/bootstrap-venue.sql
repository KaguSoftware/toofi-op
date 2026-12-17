-- bootstrap-venue.sql: the first venue and its owner on a HOSTED project. Run ONCE.
--
-- seed.sql is local development only and never touches a hosted project, so a
-- fresh hosted database has no venue and nobody who can sign in. This script
-- adds the venue, its settings and the first owner. Everything else (staff,
-- menu, floor, tax groups) the owner then sets up in the app.
--
-- Before running it, create the owner's login in the Supabase dashboard:
-- Authentication > Users > Add user > Create new user, with "Auto Confirm User"
-- ticked. This script links that login to the new venue as its owner.
--
-- Run it with psql against the hosted database (docs/GO-LIVE.md, step 6):
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
--     -v venue_name='Lilan' \
--     -v owner_email='owner@example.com' \
--     -v owner_name='Full Name' \
--     -v owner_pin='123456' \
--     -f packages/db/supabase/bootstrap-venue.sql
--
-- It refuses to run when a venue already exists, when the login is missing, or
-- when the PIN is not 6 to 12 digits or is all one digit. All or nothing.

\set ON_ERROR_STOP on

begin;

select set_config('rop.venue_name', :'venue_name', true),
       set_config('rop.owner_email', :'owner_email', true),
       set_config('rop.owner_name', :'owner_name', true),
       set_config('rop.owner_pin', :'owner_pin', true);

do $bootstrap_venue$
declare
  v_name  text := btrim(current_setting('rop.venue_name'));
  v_email text := lower(btrim(current_setting('rop.owner_email')));
  v_owner text := btrim(current_setting('rop.owner_name'));
  v_pin   text := current_setting('rop.owner_pin');
  v_user  uuid;
  v_venue uuid;
begin
  if exists (select 1 from venues) then
    raise exception 'A venue already exists. This script only sets up an empty database.';
  end if;
  if exists (select 1 from auth.users where email like '%@demo.local') then
    raise exception 'Demo logins from seed.sql are in this database. It must never be seeded.';
  end if;
  if v_name = '' or v_owner = '' then
    raise exception 'venue_name and owner_name must not be empty.';
  end if;
  if v_pin !~ '^[0-9]{6,12}$' or app.pin_is_weak(v_pin) then
    raise exception 'owner_pin must be 6 to 12 digits and not all the same digit.';
  end if;

  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is null then
    raise exception 'No login with the email %. Add the user in the dashboard first (Authentication > Users).', v_email;
  end if;

  insert into venues (name, timezone) values (v_name, 'Asia/Baghdad') returning id into v_venue;

  insert into venue_settings (venue_id, receipt_header_en, receipt_header_ar)
  values (v_venue, v_name, v_name);

  insert into staff (id, venue_id, full_name, role, pin_hash)
  values (v_user, v_venue, v_owner, 'owner', extensions.crypt(v_pin, extensions.gen_salt('bf')));

  raise notice 'Venue "%" created with % as its owner.', v_name, v_email;
end $bootstrap_venue$;

commit;
