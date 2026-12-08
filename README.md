# Fena Orders module

The Orders module of an e-commerce system, built for the Fena full-stack assessment: create an
order with a coupon and VAT, pay it (simulated), let unpaid orders expire after 10 minutes, send a
confirmation email (simulated, through Mailpit), refund it (simulated), and manage orders in a web
UI.

- **Backend:** Node.js 22, TypeScript, Express 5 (`apps/api`); a BullMQ worker (`apps/worker`).
- **Frontend:** React 19, Vite, React Router, TanStack Query (`apps/web`).
- **Data:** PostgreSQL 16 (source of truth, plain SQL migrations), Redis 7 (job delivery only).
- **Shared:** pricing, status model, zod schemas, error codes and DTO types in `packages/shared`,
  used by the API, the worker and the UI.

More detail: [architecture](docs/architecture.md), [technical decisions](docs/decisions.md),
[requirements and acceptance criteria](docs/requirements.md),
[AI-assisted development](docs/ai-usage.md).

## Prerequisites (macOS)

- Node.js 22 (22.12 or newer) and npm 10. With Homebrew: `brew install node@22`; or use `nvm`.
- Docker Desktop (for PostgreSQL, Redis and Mailpit).
- Free ports 5432, 6379, 1025, 8025, 3000 and 5173. Stop a locally installed PostgreSQL or Redis
  first, or change the ports in `docker-compose.yml` and `.env`.

## Quick start

```sh
cp .env.example .env
docker compose up -d        # PostgreSQL, Redis, Mailpit
npm install
npm run db:migrate          # creates the schema
npm run db:seed             # loads the seed customers, coupons and products
npm run dev                 # API, worker and web together
```

| What                  | URL                                                     |
| --------------------- | ------------------------------------------------------- |
| Web app               | http://localhost:5173                                   |
| API                   | http://localhost:3000 (e.g. `/api/products`, `/health`) |
| Mailpit (sent emails) | http://localhost:8025                                   |

The web dev server proxies `/api` to the API, so the browser only talks to port 5173.

### API

| Method and path                 | Purpose                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /api/products`             | Catalogue with ex-VAT prices per currency                                                               |
| `POST /api/orders/quote`        | Price review with the same pricing as creation; reserves nothing                                        |
| `POST /api/orders`              | Create an order `{ email, items: [{ productId, quantity }], couponCode?, deliveryCountry?, currency? }` |
| `GET /api/orders?email=`        | A customer's orders, newest first                                                                       |
| `GET /api/orders/:id`           | Order details, including `availableActions` and the email status                                        |
| `POST /api/orders/:id/payments` | Simulated payment `{ outcome: "success" \| "failure" }`                                                 |
| `POST /api/orders/:id/refund`   | Full refund (no amount), processed asynchronously (202)                                                 |

Every error has the body `{ error: { code, message, details? } }`; the codes are listed in
`packages/shared/src/errors.ts`.

## Demo walkthrough

1. **Order with a coupon.** Open http://localhost:5173. Add _Oak desk_ twice, _USB-C hub_ twice
   and _Gift wrap_ once (adding a product again raises its quantity). Go to checkout, enter
   `anna@example.com` and coupon `FURN15`, press **Review price**: the total is **£335.27**, the
   worked example of `docs/requirements.md` section 7.1. Press **Place order**.
2. **Pay.** The order page shows a countdown to `expiresAt`. Press **Simulate failed payment**
   (recorded, the order stays payable), then **Simulate successful payment**. The confirmation email
   status changes from _Queued for sending_ to _Sent_ without a reload; the email is in Mailpit.
3. **Refund.** Press **Request full refund**: _Refund in progress_, then _Refunded_.
4. **A rejected coupon.** Order only furniture with coupon `TECH20` (electronics only): the
   reason is shown next to the coupon field and the cart is kept (OQ-1).
5. **My orders.** Open **My orders** and enter `anna@example.com`.

**See expiry quickly.** Set `ORDER_PAYMENT_TTL_SECONDS=30` in `.env` and restart `npm run dev`.
Create an order and wait: about 30 s later the order page shows _Expired_ / _Cancelled_ by itself
and the stock is back. (The delayed job expires it on time; the sweeper, every 60 s, is the safety
net. A payment after `expiresAt` is rejected with 409 even before either runs.)

**Email failures.** Set `EMAIL_FAILURE_RATE=1` (optionally `RETRY_BACKOFF_MS=200` for faster
retries) and restart. After a successful payment the email is retried `EMAIL_MAX_ATTEMPTS` (5)
times and then shows _Could not be delivered after 5 attempts_; payment and order statuses do not
change. With `EMAIL_FAILURE_RATE=0.5` some attempts fail and are
retried; the email is usually delivered by a later attempt (the status shows the retries).

**Re-send failed emails.** Set `EMAIL_FAILURE_RATE=0`, restart, and with the worker running:

```sh
npm run notifications:resend                 # every notification in status failed
npm run notifications:resend -- --id <uuid>  # one notification (id from the notifications table)
```

The notifications go back to `pending` and the worker sends them.

**Refund failures.** `REFUND_FAILURE_RATE=0.5`: refund attempts fail at random and are retried
(_Refund … is being retried after N attempts failed_). `REFUND_FAILURE_RATE=1`: after
`REFUND_MAX_ATTEMPTS` the refund is marked failed, the order stays _Refund in progress_ and the
worker logs an error for manual follow-up.

## Seed data

No data file came with the brief, so the seed (`packages/db/seed/*.json`, in the §6 shape) is
generated to cover the edge cases. `npm run db:seed -- <customers.json> <products.json>` loads
other files in the same shape.

| Customer      | Email                | Country / currency | Coupons                                                                                  |
| ------------- | -------------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| Anna Smith    | `anna@example.com`   | GB / GBP           | `WELCOME10` 10% all, `FURN15` 15% furniture, `TECH20` 20% electronics, `SPRING5` expired |
| Ciarán Murphy | `ciaran@example.com` | IE / EUR           | `WELCOME10` 10% all, `TECH10` 10% electronics                                            |
| George Brown  | `george@example.com` | GB / EUR           | none                                                                                     |

| Product                | Category    | Stock | Note                                      |
| ---------------------- | ----------- | ----- | ----------------------------------------- |
| Oak desk               | furniture   | 25    | Used in the worked example                |
| Ergonomic office chair | furniture   | 2     | Low stock: try ordering 3 (409)           |
| USB-C hub              | electronics | 100   |                                           |
| 27-inch 4K monitor     | electronics | 0     | Can be sold out of stock (stock goes < 0) |
| Gift wrap              | none        | 500   | Discounted only by an all-products coupon |
| UK plug adapter        | electronics | 40    | Sold in GBP and EUR, to GB and IE         |
| Irish linen throw      | none        | 15    | Sold in GBP and EUR, to GB and IE         |

`WELCOME10` exists for two customers: a coupon is identified by customer and code.

## Scripts

| Script                                                | What it does                                         |
| ----------------------------------------------------- | ---------------------------------------------------- |
| `npm run dev`                                         | API, worker and web dev server together (watch mode) |
| `npm run dev:api` / `dev:worker` / `dev:web`          | One of them                                          |
| `npm run start:api` / `start:worker`                  | API or worker without watch mode                     |
| `npm run build:web`                                   | Production build of the web app to `apps/web/dist`   |
| `npm run db:migrate`                                  | Applies pending SQL migrations                       |
| `npm run db:seed`                                     | Loads the seed data (inserts missing rows only)      |
| `npm run notifications:resend`                        | Re-queues failed confirmation emails                 |
| `npm test`                                            | All tests (unit, integration, web)                   |
| `npm run test:unit` / `test:integration` / `test:web` | One test project                                     |
| `npm run lint`                                        | ESLint and Prettier check                            |
| `npm run typecheck`                                   | TypeScript for the backend packages and the web app  |
| `npm run format`                                      | Prettier write                                       |

All settings are in `.env.example`, with comments.

## Running the tests

```sh
docker compose up -d   # the integration tests need PostgreSQL and Redis
npm test
```

- **Test database.** On its first start with an empty volume, the PostgreSQL container runs
  `docker/postgres/init/01-create-test-database.sql`, which creates `fena_test`
  (`TEST_DATABASE_URL`). The integration tests apply the migrations to it before they start and
  empty all tables before each test; they refuse a database whose name does not contain `test`.
  If your volume existed before that script was added, create it once:
  `docker compose exec postgres createdb -U postgres fena_test`.
- **Redis.** Worker tests use `TEST_REDIS_URL`, else `REDIS_URL`, with a key prefix unique per test
  file, and delete their keys afterwards.
- `npm run test:unit` and `npm run test:web` need neither database nor Redis.

## Project structure

```text
apps/
  api/        Express HTTP API: orders, payments, refunds, catalogue
  worker/     Outbox relay, expiry (delayed jobs + sweeper), email, refunds, re-send script
  web/        React single-page app (Vite)
packages/
  shared/     Pricing, status model, zod schemas, error catalogue, DTO types, formatMoney
  db/         pg pool, SQL migrations, seed data and loader, expiry transition, test support
docker/       PostgreSQL init script (creates the test database)
docs/         Requirements, decisions, architecture, AI usage
```

## Assumptions

The brief leaves some business rules open. These are the assumptions and decisions we made. The full list with sources is in `docs/requirements.md` (sections 5 and 10).

- **Currency and country.** The customer picks the currency in the header (GBP or EUR) and the delivery country at checkout (GB or IE); without a choice in the request, the API uses the customer's `orderCurrency` and `deliveryCountry`. A product without a price in the chosen currency cannot be ordered. The VAT rate follows the delivery country: GB 20%, IE 23% (gov.uk and revenue.ie, checked 2026-12-06). Rates live in configuration and are copied into each order.
- **Cart.** One line per product. The UI prevents duplicate lines, and the API also rejects them.
- **Stock.** Stock is reserved when the order is created and returned if the order expires. If stock is short, the order is rejected, unless the product allows selling when out of stock; then stock may go negative.
- **Coupons.** One coupon per order. A coupon is eligible if it belongs to the customer and is not expired. A coupon without a category discounts every line; a category coupon discounts only lines of that category. If no line matches, the order is rejected and the customer sees the reason. The coupon is reserved at creation, released on expiry and used up by payment.
- **Money.** All amounts are integers in minor units. The discount comes before VAT, VAT is charged on the discounted amount, and rounding is half-up per line.
- **Customer counters.** A successful payment increments `completedOrdersCount`; expiry increments `abandonedOrdersCount`; a refund changes neither.
- **Payments.** Failed attempts are recorded, and the order stays payable until it expires. A payment after expiry is rejected. If a payment and expiry happen at the same time, an atomic status update makes sure exactly one wins.
- **Expiry.** Ten minutes after creation, processed by a background worker. The time is configurable (`ORDER_PAYMENT_TTL_SECONDS`) for demos and tests. Orders cannot be cancelled manually.
- **Emails.** Only the payment confirmation is sent. Failed sends are retried with backoff. If every retry fails, the notification is kept as `failed`, and an operator can re-send it with a documented script.
- **Refunds.** Full refunds only, processed asynchronously. They do not restore stock or the coupon. The simulated provider can fail (`REFUND_FAILURE_RATE`), and the worker retries. If every retry fails, the order stays `refund_pending` and the failure is logged for manual follow-up.
- **No authentication.** Orders are looked up by customer email, so the order list needs an email. Anyone who knows an email or an order ID can see those orders.
- **Seed data.** No data file came with the brief, so the seed is generated from the given data structures and covers the edge cases.

## Technical decisions

The full list with reasons and alternatives is in [docs/decisions.md](docs/decisions.md). The
main ones:

- **PostgreSQL is the only source of truth.** Redis only delivers jobs. Every state change and the
  event it causes are written in one transaction (transactional outbox); a relay publishes the
  events to BullMQ (ADR-003, ADR-017).
- **Atomic conditional updates** decide every race: `UPDATE … WHERE id = $1 AND payment_status =
'pending' [AND expires_at > now()]`; zero rows means 409. Stock and coupons are reserved the
  same way. Exactly one of payment and expiry wins (ADR-004, ADR-005).
- **Expiry has two paths:** a delayed job at `expiresAt` (precise) and a 60 s sweeper that reads the
  database (survives lost Redis data). A payment at or after `expiresAt` is rejected by the API
  itself (ADR-018).
- **Idempotent workers:** jobs carry the event id as `jobId`, handlers lock their row and act only on
  `pending`; retries use exponential backoff; exhausted retries end in a `failed` row, not a lost
  job (ADR-019).
- **Money** is integer minor units; VAT and discounts are basis points with exact half-up rounding
  per line (ADR-007). One pricing function serves the quote, order creation and tests.
- **The database clock** is the only clock; tests inject a test clock, so no test waits 10 minutes
  (ADR-008).
- **One error catalogue** shared by API and UI: every error is `{ code, message }`, and the UI
  places each code next to the field it concerns (ADR-009, ADR-027).
- **`pg` with plain SQL migrations** instead of the originally planned Prisma, whose engines could
  not be downloaded in the development environment (ADR-002).
- **The UI** uses TanStack Query for server state (polling while an order can change), a reducer
  for the cart, and the API's own zod schema for client-side validation (ADR-025 to ADR-028).

## Known limitations

- **No authentication** (out of scope, PDF §6). Anyone who knows a customer email can list that
  customer's orders, and anyone with an order id can act on it.
- **Email and refund jobs lost with Redis data are not recreated** (ADR-024). Expiry survives
  that (sweeper), but an email or refund job already published and then lost with all Redis data
  leaves its row `pending`. Compose Redis runs with append-only persistence to make this unlikely;
  a reconciliation sweep would close the gap.
- **At-least-once email delivery:** if the worker dies after the SMTP server accepted a message
  but before it recorded `sent`, the retry sends it again (ADR-019).
- **Failed refunds need manual follow-up.** After the last retry the order stays
  `refund_pending` and an error is logged; there is no operator tool for it yet. The re-send script
  covers failed emails only.
- **No manual cancellation**: an order is cancelled only by expiry (R7).
- **Status lag after expiry:** until the worker runs (on time with the delayed job, at most 60 s
  with the sweeper) the stored status stays `pending`; payment is already rejected, and the UI
  shows that the window has closed (OQ-10).
- **Currency in the cart:** the UI learns the customer's currency only from the price review, so a
  product without a price in that currency can be added and is then rejected on its cart line
  (ADR-029).
- **Not executed in the development environment:** `docker compose` (Docker was not available; a
  local SMTP server stood in for Mailpit in tests and the smoke test), and the web UI in a real
  browser. The UI was tested in jsdom and through the Vite proxy with curl; the 360 px / 1280 px
  layout (AC-14-7) was not checked visually.
- **ub-mode quality gates** (`crapper`, `dryer`, `mutator`, see `CLAUDE.md`) were not run: the tools
  are not installed in the development environment. Hand-made mutants were used instead (see the
  end of `docs/decisions.md`).
- **No build step for the API and worker**; they run TypeScript through `tsx`.

## Automated tests

372 tests in three Vitest projects (`npm test`):

| Project       | What                                                                                                                                                                                 | Needs             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| `unit`        | Pure domain: pricing (including the 7.1 example and half-up rounding), status transitions, `availableActions`, schemas, error catalogue, worker job mapping, email rendering, config | nothing           |
| `integration` | The API over HTTP (supertest) against PostgreSQL; the worker with real BullMQ and Redis, driven through the real API                                                                 | PostgreSQL, Redis |
| `web`         | The React app rendered in jsdom with a stubbed `fetch`; fake timers for countdown and polling                                                                                        | nothing           |

**Approach and why these scenarios.** I tested the places where a mistake costs money or data:

- **Pricing and VAT**, exactly, including the worked example and the rounding cases, because every
  amount the customer pays comes from there.
- **Concurrency**, with parallel HTTP requests against a real database: two orders for the last item
  (AC-1-10), two orders with one coupon (AC-3-10), a double payment (AC-7-5), a double refund
  (AC-13-5), and a payment racing the expiry (AC-8-10). These are the failures PDF §5 asks about,
  and they only show up against a real database.
- **Expiry without waiting**: an injectable clock moves time; tests cover payment just before and
  at `expiresAt`, a stopped worker, and Redis data loss (AC-9-2, AC-9-3).
- **Background processing**: outbox relay with Redis down, email retries with backoff, `failed`
  after the last attempt and the re-send script, refund retries and failure, and duplicate job
  delivery producing one email (idempotency).
- **The UI rules the business asked for**: one cart line per product, invalid carts not sent, the
  coupon reason shown next to the field (OQ-1), action buttons only from `availableActions`, the
  409 message with the refreshed status, and polling that stops when nothing can change.

Test names start with the acceptance criterion they cover (for example `AC-8-10 …`), so
`docs/requirements.md` can be traced to tests.

## Production readiness

What I would add before running this in production (component by component in
[docs/architecture.md](docs/architecture.md#implemented-simulated-needed-for-production)):

- **Security:** authentication and authorisation for customers and operators; rate limiting;
  security headers and a Content Security Policy for the web app; review of personal data (emails)
  in logs.
- **Real integrations:** a payment provider with payment intents, signed webhooks and idempotency
  keys; refunds through the provider with `refundId` as idempotency key; an email provider with
  bounce handling.
- **Reliability:** a reconciliation sweep for email and refund rows stuck in `pending` (ADR-024);
  operator tools for failed emails and refunds; outbox clean-up; managed PostgreSQL with replica,
  backups and point-in-time recovery; managed Redis with persistence and failover.
- **Observability:** metrics and alerts for outbox lag, queue depth, expiry lag, failed emails and
  refunds; tracing across API and worker; a readiness endpoint for the worker.
- **Delivery:** a CI pipeline running lint, type checks, all tests with PostgreSQL and Redis, and the
  ub-mode gates; compiled builds and container images; migrations run as a release step;
  configuration from a secret store.
- **Scale:** several API instances behind a load balancer (the API keeps no state), worker pools
  per queue, a connection pooler; the web build served from a CDN.

## AI-assisted development

See [docs/ai-usage.md](docs/ai-usage.md).
