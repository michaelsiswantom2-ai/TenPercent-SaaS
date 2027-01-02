# TenPercent

Helps subcontractors get their retainage back. It tracks what each general contractor still holds, works out release and lien or bond claim dates by state, and sends a series of firmer and firmer requests that the sub approves.

## Run it locally

You need Node 22 and a Postgres database.

```sh
npm ci
cp .env.example .env.local        # fill in the first four values
set -a; . ./.env.local; set +a
npm run db:migrate
npm run dev
```

Without a Resend key, emails (including sign-in links) print to the terminal. Without Stripe or QuickBooks keys, those pages say the feature isn't available yet.

| Command | What it does |
| --- | --- |
| `npm test` | All tests, on an in-memory Postgres |
| `npm run typecheck`, `npm run lint` | Static checks |
| `npm run states` | Checks the state rule files and rebuilds their index |
| `npm run db:generate` | Writes a migration after you change `src/db/schema.ts` |

## Where things are

| Path | What's there |
| --- | --- |
| `src/domain/` | Rules with no database: dates, the five letters, plans, CSV |
| `src/server/` | Sending, imports, billing, QuickBooks |
| `src/data/states/` | One file per state, with sources and a confidence level |
| `src/app/(site)`, `(auth)`, `(app)` | Public pages, sign-in, the signed-in app |

Prices and plan limits are in `src/domain/plans.ts`. To change a price, make a new Price in Stripe, point the environment variable at it and edit `monthly`.

## Rules worth keeping

- **Never send twice.** If the email provider doesn't confirm a send, the message becomes `unknown` and only the user can resend it.
- **Never send old numbers.** Each message stores what it was written from (`basis`). If the job has changed, it is rewritten instead of sent.
- **Firm letters always need a person.** Auto-send covers the first three steps only.
- **State rules need a source.** Use `null` and an open question for anything not confirmed. Only `high` confidence rules are quoted in letters. `low` ones carry a warning and stay out of search engines.
- **A new accounting tool** implements `AccountingConnector` in `src/server/accounting/types.ts`. MYOB is next.

## Launch

1. **Database.** Create a Postgres database and set `DATABASE_URL` to its pooled address and `DATABASE_URL_UNPOOLED` to its direct one. Production builds apply migrations. Previews don't, unless `PREVIEW_HAS_OWN_DATABASE=1`. Never point previews at the live database.
2. **Hosting.** Import the repository in Vercel on a paid plan (the free one is for non-commercial use). Set every variable in `.env.example`, with `APP_URL` as the real address. Keep `ENCRYPTION_KEY` safe: losing it disconnects every QuickBooks account.
3. **Email.** Verify a sending domain in Resend. Add a webhook to `/api/resend/webhook` for `email.delivered`, `email.bounced` and `email.complained`.
4. **Billing.** In Stripe, make three monthly prices, switch on the customer portal and limit customers to one subscription. Add a webhook to `/api/stripe/webhook` for `checkout.session.completed` and `customer.subscription.created`, `.updated` and `.deleted`.
5. **QuickBooks.** Make an Intuit developer app with the accounting scope. Set its redirect address to `/api/quickbooks/callback` and its webhook to `/api/quickbooks/webhook`. Intuit reviews the app before production keys work.
6. **Legal.** Fill in `src/app/(site)/operator.ts`. Have a construction attorney check the state rules and a lawyer check the terms and privacy pages.
7. **Check the daily run.** It fires at 15:00, 16:00 and 17:00 UTC; the later ones only pick up what's left. After the first deploy, check its log and confirm that a public POST to `/api/jobs/daily` is refused.
8. **Try it for real.** Send a request to your own address, let one bounce, and buy and cancel a plan in Stripe test mode.

If a contractor asks to stop getting email, add their address in lower case to the `blocked_email` table.
