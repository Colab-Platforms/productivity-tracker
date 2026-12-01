# Avatar HRMS demo: how to run it, safely

The demo is a SEPARATE copy of the same app, with its own database full of invented people. One universal login, then switch between Admin, HR, Manager and Employee.
Nothing in it is real, and it can never reach the live HRMS because it shares nothing with it.

## What keeps it isolated

- **Own database.** The demo server refuses to start unless its database contains the `demo_marker` table (made only by the demo seed). Pointed at the live database by mistake it exits immediately without serving anything.
- **The seed refuses real data.** It will not touch any database that holds a user whose code is not `DEMO-...`.
- **Own secrets.** The demo server has its own `DATABASE_URL`, `JWT_SECRET` and `DEMO_PASSWORD`. Never copy the live `.env` to the demo host. A token from one server is not valid on the other.
- **Email and AI are off** in demo mode. Nothing is ever sent, and no key is spent.
- **Files and chat live inside the demo database/server**, so uploads, notifications and live updates stay there too.
- The demo routes (`/api/demo/*`) exist only when `DEMO_MODE=true`. On the live server they answer 404.

## Run it

1. Create a NEW, empty PostgreSQL database for the demo (for example a new Neon project or branch with `demo` in its name). Never reuse the live one.
2. From `backend/`, with that database in `DATABASE_URL` and `DIRECT_URL`:
   ```
   npx prisma migrate deploy
   DEMO_DATABASE_URL=<the demo database url> npx tsx scripts/demo-seed.ts
   ```
3. Start the demo backend with its own environment:
   ```
   DEMO_MODE=true  DEMO_USERNAME=demo  DEMO_PASSWORD=<choose one>  JWT_SECRET=<a new random value>
   DATABASE_URL=<demo db>  DIRECT_URL=<demo db>  CORS_ORIGIN=<the demo frontend address>  npx tsx src/server.ts
   ```
4. Build and start the frontend against the DEMO backend (the address is fixed at build time):
   ```
   NEXT_PUBLIC_API_URL=<demo backend address>/api  npx next build  &&  npx next start
   ```
5. Share the demo frontend address, the username (`demo` unless you changed it) and the password. Anyone signing in lands on the Admin view and uses the bar at the bottom of the screen to switch role.

## While people use it

- The bar at the bottom always says DEMO MODE, shows "Viewing as: <role>", switches role, can send a sample alert (to see the pop-up) and resets the data after a confirmation.
- The data refreshes itself when the day changes and every 2.5 hours, so a live Team Huddle is always running for whoever opens it.
- Tell testers they may click anything: Reset demo data puts everything back.

## What the fictional data contains

Two fictional companies, 14 people with a hierarchy, about 20 working days of attendance (late arrivals, absences, long breaks, a corrected break and a break nobody ended), tasks with
timers and manager ratings, manager evaluations (Evaluated and Updated), leave requests at every stage, documents in every verification state, meetings and live Team Huddles,
Query Desk queries and department requests, payslips, holidays, notifications, and fictional profile details. There are no real names, photos, phone numbers, emails or documents.

## Option B: the demo inside the live server (/demo)

Instead of a second deployment, the live server can carry the demo. Add three settings on the live host: `DEMO_DATABASE_URL` (a NEW database with "demo" in its name, seeded with `scripts/demo-seed.ts`), `DEMO_JWT_SECRET` (different from `JWT_SECRET`) and `DEMO_PASSWORD`.
People open `https://<your site>/demo`. The server keeps the two worlds apart in code (separate database client and signing secret for everything under `/api/demo-app`), but they share one process, so the separate deployment above remains the stronger isolation.
Remove any of the three settings and the demo disappears.

## Option C: the demo as its own area INSIDE your existing database (no new database)

The demo gets a private schema `demo` (its own copy of every table) and a separate database login `demo_app` that has no rights on your live tables, so even a bug could not read or change live data.
1. `ADMIN_DB_URL=<your live owner connection string> node scripts/demo-schema-setup.cjs` (a dry run), then again with `--apply`. It prints the `DEMO_DATABASE_URL` once.
2. `DIRECT_URL=<that url> DATABASE_URL=<that url> npx prisma migrate deploy`
3. `DEMO_DATABASE_URL=<that url> npx tsx scripts/demo-seed.ts`
4. On the host set `DEMO_DATABASE_URL` and `DEMO_JWT_SECRET` (a new long random value). Leave `DEMO_PASSWORD` out so `/demo` opens straight in. Redeploy.
To remove it later: `drop schema demo cascade; drop owned by demo_app; drop role demo_app;`
