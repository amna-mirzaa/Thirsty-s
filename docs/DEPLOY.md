# Deploying the free live version (Netlify + Supabase)

Cost: **$0 a month** on the Netlify Free and Supabase Free plans. Neither plan
needs a credit card for this setup.

| Piece | Service | Free-plan limits that matter |
| --- | --- | --- |
| Website | Netlify Free | 300 credits a month, hard cap. A production deploy costs 15 credits; traffic for one store costs very little. If credits run out, the site shows "Site not available" until the next month. |
| Database and staff logins | Supabase Free | 500 MB database (years of closings), 2 projects. The project pauses after 7 days with **no** use; daily closings keep it awake. No automatic backups, so the nightly GitHub backup below covers that. |
| Backups | GitHub Actions | Nightly copy of the database kept 30 days as a private download in this repository. |

**Keep production deploys to about 10 a month.** Every merge into `main`
redeploys the site (15 credits). Group changes before merging.

Secrets (keys, passwords, tokens) go only into the Netlify dashboard, the
Supabase dashboard, or GitHub repository secrets. Never into code, chat or email.

## 1. Supabase project (owner does this once)

1. Sign in at https://supabase.com with GitHub. **New project**: name
   `lottery-inventory`, region **East US**, plan **Free**. Choose a strong
   database password and keep it in a password manager.
2. **Authentication → Sign In / Providers → Email**: turn **off** "Allow new
   users to sign up". Staff accounts are created by the owner only.
3. In GitHub: **Thirsty-s → Settings → Secrets and variables → Actions → New
   repository secret**, add:
   - `SUPABASE_ACCESS_TOKEN`: create at https://supabase.com/dashboard/account/tokens
   - `SUPABASE_DB_PASSWORD`: the password from step 1
   - `SUPABASE_PROJECT_ID`: Supabase → Project Settings → General → Project ID
4. GitHub → **Actions → Deploy database migrations → Run workflow**. This
   creates all the tables, rules and default ticket prices.
5. Create the owner login: Supabase → **Authentication → Users → Add user →
   Create new user**, enter your email and a strong password, tick
   **Auto Confirm User**. Then **SQL Editor → New query**, and run (with your
   email and name):

   ```sql
   insert into public.profiles (id, display_name, role, can_submit_closing)
   select id, 'Your Name', 'owner', true from auth.users where email = 'you@example.com';
   update public.store_settings set store_name = 'Your Store Name';
   ```

   Cashiers are then added from the app's **Staff** page.

## 2. Netlify site (owner does this once)

1. Sign in at https://app.netlify.com with GitHub (Free plan).
2. **Add new project → Import an existing project → GitHub → Thirsty-s**,
   branch `main`. Build settings come from `netlify.toml`.
3. Before the first deploy, open **Environment variables** and add (values
   from Supabase → Project Settings → API Keys / Data API):
   - `NEXT_PUBLIC_SUPABASE_URL`: the project URL
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: the publishable key
   - `SUPABASE_SECRET_KEY`: a **secret** key; tick "Contains secret values"
4. Deploy. Note the site address (for example `https://thirstys.netlify.app`).
5. Supabase → **Authentication → URL Configuration → Site URL**: set it to
   that address.

## 3. Database changes later

After merging a pull request that adds a file to `supabase/migrations/`,
run **Actions → Deploy database migrations** again. Migrations only add or
change structure; they never delete closing history.

## Backups and restore

- **Backups**: the **Back up database** workflow runs every night (about
  4:30–5:30 AM Maryland time) and can be run by hand. Each run's files
  (`roles.sql`, `schema.sql`, `data.sql`) are under Actions → the run →
  Artifacts. They include staff login records, so only download them to a
  trusted computer.
- **Restore** (into a new, empty Supabase project, with the
  [Supabase CLI](https://supabase.com/docs/guides/cli) and `psql`):

  ```sh
  psql --single-transaction --variable ON_ERROR_STOP=1 \
    --file roles.sql --file schema.sql \
    --command 'SET session_replication_role = replica' \
    --file data.sql --dbname "$NEW_DB_URL"
  ```

  (This is Supabase's documented restore command. A full restore drill has
  not been run yet; do one before relying on it.)

  Then point the Netlify environment variables at the new project.
- **If the database was paused** (no use for 7 days): Supabase dashboard →
  the project → **Restore project**. Data is kept.
