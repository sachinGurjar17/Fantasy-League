# Touchline · ISL Fantasy League

Touchline is a React, Vite and TypeScript fantasy football app using Firebase Authentication and Cloud Firestore. It is designed for Firebase's Spark plan and does not use Cloud Functions. Optional match data is imported manually from GOAL API by a local Node.js script; the website reads the Firestore cache and never calls GOAL API. Firebase Hosting is optional.

Fantasy scores and leaderboard totals are derived by the client from published base-score records and saved squads. They are not server-authoritative. The manual admin scoring workflow remains the source for per-player fantasy points.

## GOAL API local sync

The importer runs on your Ubuntu laptop. Use only a GOAL API plan that remains free for your expected usage; confirm the current price and quota in your account before syncing. Keep the API key and Firebase service-account JSON under `scripts/sync/`; neither belongs in Vite variables, frontend code, or Git. The importer has a configurable local daily request ceiling and stores a request ledger under `scripts/sync/.cache`. GOAL API quota is plan-specific and can change, so use the API dashboard and response quota headers instead of assuming a fixed free quota. See [GOAL API docs](https://goal-api.com/documentation), its [OpenAPI schema](https://goal-api.com/openapi.json), the [ISL guide](https://goal-api.com/blog/indian-super-league-api), and the [pricing page](https://goal-api.com/pricing).

The documented GOAL API provides league, team, team-squad, fixture/result, fixture-event, lineup, team match-statistics and player profile/statistics endpoints. Its API reference does not define an individual-player-per-fixture statistics shape. The importer checks the live fixture-stat responses for a non-empty player-stat payload and preserves any such response for review, but it does not interpret unverified fields or calculate fantasy points from them. Enter and correct points through Admin → Matchday Scoring. For catalog refreshes, the official ISL club squad pages define the current roster; GOAL API profiles are matched to those players for images and provider IDs, and duplicate/out-of-season club rows are excluded. Player aggregate fields are not used as matchday stats.

### One-time setup

1. Use Node.js 22 or newer. Install the sync tool's dependencies:

   ```sh
   npm --prefix scripts/sync install
   ```

2. Get a GOAL API key from your provider account. Copy the example environment file and keep its permissions private:

   ```sh
   cp scripts/sync/.env.example scripts/sync/.env
   chmod 600 scripts/sync/.env
   ```

   Set `GOAL_API_KEY=...` in `scripts/sync/.env`. Do not use a `VITE_` prefix, the root `.env.local`, or frontend code.

3. In Firebase Console → Project settings → Service accounts, create/download a private key JSON for this app's Firebase project. Store it locally:

   ```sh
   mkdir -p scripts/sync/credentials
   chmod 700 scripts/sync/credentials
   # Move the downloaded JSON into scripts/sync/credentials/serviceAccountKey.json
   chmod 600 scripts/sync/credentials/serviceAccountKey.json
   ```

   The local sync process uses Firebase Admin to write imported cache records. It never imports Admin SDK credentials into the website. `.gitignore` excludes the credentials directory, service-account key patterns, `.env` files and local sync cache.

4. Keep Firebase on Spark. Create the Firestore database in production mode and deploy this repository's rules as shown under [Firebase setup](#firebase-spark-setup). The importer does not deploy Functions, turn on billing, or change your Firebase plan.

### Sync process

1. Discover the actual ISL entry and season rows returned for your API key. The repository does not hard-code a league ID:

   ```sh
   npm --prefix scripts/sync run discover
   ```

   Copy the exact Indian Super League entry for India and its season. Discovery uses GOAL API's paginated `GET /leagues?search=Indian%20Super%20League` response. GOAL API may expose separate records for seasons; use the exact ID and season returned together.

2. Create a catalog preview. The preview verifies the league identity and selected season against the live league record, then checks teams, team squads and season fixtures before preparing the plan:

   ```sh
   npm --prefix scripts/sync run preview -- --league-id <ID_FROM_DISCOVERY> --season <SEASON_FROM_DISCOVERY> --scope catalog
   ```

   Review the console summary and `scripts/sync/.cache/goal-api-import-plan.json`. This preview calls GOAL API and the public ISL squad pages, then writes preview status metadata to `integrations/goalApi`; it does not write imported teams, players, or fixtures. If a GOAL API player profile cannot be matched, the current official ISL player is still included without the missing provider profile. The importer uses offset/limit pagination and does not label season aggregate player numbers as matchday statistics.

3. Apply the reviewed catalog plan:

   ```sh
   npm --prefix scripts/sync run apply
   ```

   Type the requested `APPLY <ID>-<SEASON>-catalog` token. Seasons may be a year or a range exactly as GOAL API reports it, such as `2026/2027`. To inspect the saved plan without importing records, run `npm --prefix scripts/sync run apply -- --dry-run`.

4. Import completed match details in small batches. Every selected fixture may use up to three API requests: events, lineups and team-level match statistics. `--fixture-limit 5` is the default to control quota use:

   ```sh
   npm --prefix scripts/sync run preview -- --league-id <ID_FROM_DISCOVERY> --season <SEASON_FROM_DISCOVERY> --scope details --fixture-limit 5
   npm --prefix scripts/sync run apply
   ```

   Repeat the preview and apply commands to process the next completed fixtures. Once a fixture has been attempted it is skipped on later batches, even if an endpoint failed, so it cannot repeatedly consume quota and block later fixtures. Use `--retry-failed` to retry attempted fixtures whose detail import was incomplete, or `--force-details` to deliberately refresh the first batch. Failed endpoints are listed and are not treated as available data. A details preview's confirmation token ends in `-details`.

5. In Admin → API data sync, refresh the cached status and map each fixture to a fantasy matchday. In Admin → Players, filter profiles by club and review the suggested price and estimated points per appearance. Suggestions use available imported aggregate goals, assists, appearances and cards with the saved scoring configuration; missing minutes and clean-sheet details are not guessed. The price formula is a transparent draft heuristic, not an official FPL value. Bulk apply updates unpriced or previously estimated players, skips manual prices, and does not activate players. Use Admin → Matchday Scoring to enter or correct base points, then publish the matchday using the existing admin workflow.

The local importer uses a conservative safety ceiling of 40 requests per UTC day by default. Set `API_REQUEST_BUDGET` in `scripts/sync/.env` to a lower amount if needed, based on the quota left in your GOAL API account. `--max-requests <N>` limits one run further. Do not raise the local ceiling beyond the provider's displayed remaining quota. The importer reads `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` when returned, stops when its local or reported quota is exhausted, and does not automatically retry failed requests. The local ledger is not the provider's authoritative quota counter.

### Firestore cache shape

| Firestore path                                    | Contents                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `footballTeams/gat_{goalApiId}`                   | GOAL API team ID, external ID, name, badge and venue fields when present            |
| `players/gap_{goalApiId}`                         | Matched player profile, image, mapped position, current team and aggregate fields   |
| `players/isl_{officialIslId}`                     | Current official ISL player with no matching GOAL API profile                       |
| `footballFixtures/gaf_{goalApiId}`                | Kickoff, fixture status, score, club names, round and matchday mapping              |
| `publicFixtures/gaf_{goalApiId}`                  | Public schedule fields used for the upcoming fixture list on Home                   |
| `footballFixtures/gaf_{goalApiId}.goalApiDetails` | Events, lineups, team statistics, endpoint-availability flags and import timestamp  |
| `integrations/goalApi` and `syncRuns/{runId}`     | Preview hash, request estimate/use, quota headers, sync status, warnings and counts |

IDs are derived deterministically from GOAL API or official ISL player IDs. Repeating a catalog import updates the same Firestore documents. Player prices, active flags, manual profile overrides and fixture-to-matchday mappings are preserved. New imported players start inactive with price `0` and `fantasyPriceSet: false`, so an admin must set a price and activate them. Public schedule reads use a separate whitelisted `publicFixtures` collection; the full fixture cache remains restricted. Detail sync replaces the fixture's cached provider detail object; it does not add fantasy points.

### Testing the sync code

Run the offline tests and type check:

```sh
npm run test:sync
npm run typecheck:sync
```

The automated importer tests use mocked API responses. To verify real account coverage, run `discover`, then the catalog preview for a returned exact ISL league/season. Review GOAL API's live quota dashboard and the preview's endpoint warnings before applying. No API key or service account is needed for offline tests.

## Firebase Spark setup

1. Create a Firebase project and keep it on the Spark plan. Do not enable billing.
2. Add a Web app in Project settings and copy its public web config to `.env.local` (start from `.env.example`).
3. In Firebase Authentication, enable Email/Password.
4. Create Cloud Firestore in production mode and choose its location. Firebase does not let you change the location later.
5. Install Firebase CLI, sign in and select the same project used by `VITE_FIREBASE_PROJECT_ID`:

   ```sh
   npm install
   npm install --global firebase-tools
   firebase login
   firebase use --add
   npm run deploy:rules
   ```

   Alternatively, paste `firestore.rules` into Firebase Console → Firestore Database → Rules and publish. Do not use open/test-mode rules for signup or squad saves.

6. Run the app locally:

   ```sh
   npm run dev
   ```

The Firebase web config is public client configuration; it does not grant admin access. Never put service-account keys or Admin SDK credentials in `.env.local`, `src/`, Vite, or Firebase Hosting. For optional Hosting, select the Firebase project and run `npm run deploy:hosting`.

## Provision the first administrator

Admin access is an operator-managed Firestore allowlist, created outside the public client:

1. Register the intended administrator through the app.
2. In Firebase Console → Authentication, copy that account's UID.
3. In Firestore Console, create `admins/{UID}` with the boolean field `enabled: true`.
4. Have the admin sign out and back in, then open `/admin`.

The public client cannot create, update, list or delete `admins` records. Firestore Rules check the protected document for every admin write. Disable/remove it in Firebase Console to revoke access. The signup form cannot promote a user.

## Local Firebase testing

Install Firebase CLI and start the Auth/Firestore emulators:

```sh
cp .env.example .env.local
# Add Firebase web-app values and set VITE_USE_FIREBASE_EMULATORS=true.
npm run emulators
```

Use a separate Firebase test project for any service-account sync write; never point local test data at production unless that is intentional.
