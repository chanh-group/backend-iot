# backend-iot

Install dependencies:

```bash
bun install
```

Provide `DATABASE_URL`, `MQTT_URL`, `MQTT_USERNAME`, and `MQTT_PASSWORD`
through your local secret manager or shell environment (do not commit them or put
real credentials in shell history).
For local development, `MQTT_URL` may use `mqtt://`; production requires `mqtts://`
and uses normal certificate verification. Embedded MQTT URL credentials and
certificate-verification overrides are rejected. Do not use an insecure TLS
override.

```bash
export DATABASE_URL='<secret PostgreSQL connection URL>'
export MQTT_URL='mqtt://localhost:1883' # use mqtts://broker:8883 in production
export AUTH_ORIGIN='http://localhost:3000' # exact browser origin; use HTTPS in production
read -rp 'MQTT username: ' MQTT_USERNAME; export MQTT_USERNAME
read -rsp 'MQTT password: ' MQTT_PASSWORD; printf '\n'; export MQTT_PASSWORD
```

Apply the checked-in schema migration before starting the service:

```bash
bunx drizzle-kit migrate
bun run index.ts
```

The migration command uses `DATABASE_URL` from the environment and applies all checked-in migrations, including `0005_alert_events`, `0006_access_grants`, `0007_alert_ack_users`, and `0008_push_foundation`. Apply migrations through `0008_push_foundation` before starting the service: startup requires the `nodes`, `readings`, `alerts`, `alert_events`, auth, and push tables (`push_device_registrations` and `push_tasks`), plus `alerts.acknowledged_by_user_id`, before connecting MQTT or serving requests. It fails startup if any are missing. Alert transitions enqueue `push_tasks` in the same transaction, so migration `0008_push_foundation` is required even if push delivery is not enabled. Migration `0005_alert_events` creates the transition table without backfilling existing alerts; migration `0007_alert_ack_users` adds the ACK actor column and its foreign key; migration `0008_push_foundation` creates the device registration and push task tables.

Set `AUTH_ORIGIN` to the exact browser origin (scheme, host, and optional port), for example `http://localhost:3000` in local development or `https://iot.example` in production. Browser auth uses the session cookie; browser mutations require exact `AUTH_ORIGIN` and JSON. Native Android auth is supported: `POST /api/auth/native/login` returns an opaque session token with `Cache-Control: no-store`; send it as `Authorization: Bearer <token>` to `/api/auth/me`, protected nodes/alerts REST endpoints, permitted mutations, `POST /api/auth/native/logout`, and `GET /ws/native`. Native requests must omit both `Origin` and `Cookie`; mixed Bearer/cookie or Bearer/Origin requests are rejected. Store tokens securely, never log them or place them in URLs, and use HTTPS/WSS in production. Protected `/api/*` responses other than health are marked `Cache-Control: no-store`. Do not put the backend behind a publicly reachable proxy unless the proxy/backend network boundary is restricted; login rate limiting uses the direct peer IP and deliberately ignores `X-Forwarded-For`.

Bootstrap the one admin interactively after migration. Password input is read from a TTY in no-echo mode; printable ASCII input only; non-interactive use is refused:

```bash
bun run bootstrap-admin
```

The command requires `DATABASE_URL`, takes a PostgreSQL advisory transaction lock, refuses an existing admin, and the database singleton constraint independently prevents a second admin. Do not pass secrets in command arguments or use environment variables for the password. Admin bootstrap does not run over HTTP.

Register a node explicitly after migration. The example supplies only the node
ID; `psql` prompts for the database password:

```bash
psql --host=localhost --username='<local-db-user>' --dbname=iot --password \
  --set=node_id=kho_A_01 \
  --command="INSERT INTO nodes (node_id) VALUES (:'node_id') ON CONFLICT (node_id) DO NOTHING"
```

The password is not exposed in the command line. Repeat with the node's approved
ID. Registration never creates MQTT credentials;
configure per-node broker accounts and ACLs separately through the broker's
secret-management process.

`NODE_ENV` defaults to `development`, `LOG_LEVEL` to `info`, and `PORT` to
`3000`. Invalid or missing configuration stops startup without printing its
values. On `SIGINT`/`SIGTERM`, each service resource is closed even if another
close operation fails.

`GET /api/health` reports liveness only; it does not check PostgreSQL or MQTT.

## MQTT telemetry validation

MQTT telemetry ingestion subscribes to `granary/+/telemetry` and passes matching
messages through `src/telemetry/validate.ts` before persistence. Invalid topics or
payloads are rejected. Valid telemetry is saved only when its node is registered
and active; unknown or inactive nodes are ignored, and ingestion never creates
nodes implicitly. The database check and telemetry write run in a transaction.

The validator returns only the known telemetry fields. `mode` and `state` are
checked as non-empty strings, but their allowed values are not defined; callers
must not assume an enum until firmware and backend agree on one. The representation
of sensor readings when `sensor_ok` is false (including whether readings may be
`null`) is also unresolved, so downstream handling must not treat such values as
reliable measurements or assume `null` is valid yet.

The 1024-byte payload limit is a temporary implementation limit, not a finalized
firmware contract. Confirm it with the firmware team before integration and
adjust both sides if needed.

Available checks and formatting:

```bash
bun run test
bun run typecheck
bun run fmt --check
bun run lint
```

Integration suites are separate from unit tests and fail immediately when their
required configuration is absent; they never skip as a successful run. Use only
throwaway local PostgreSQL databases ending in `_test` and a local-only MQTT
broker dedicated to tests. Do not point integration tests at production, shared,
remote, or valuable services. Provision services and credentials yourself; the
tests do not start, migrate, or clean up services. Apply migrations explicitly
with a test-only `DATABASE_URL` before running suites.

Auth integration:

```bash
export AUTH_TEST_DATABASE_URL='postgres://<user>:<password>@localhost:5432/<database>_test'
export AUTH_TEST_DATABASE_ISOLATED=true
export AUTH_TEST_DATABASE_MIGRATED=true
bun run test:integration:auth
```

Node repository integration requires only the isolated, migrated test database:

```bash
export TEST_DATABASE_URL='postgres://<user>:<password>@localhost:5432/<database>_test'
export TEST_DATABASE_ISOLATED=true
export TEST_DATABASE_MIGRATED=true
bun run test:integration:nodes
```

MQTT-to-PostgreSQL integration additionally requires a loopback test broker,
backend and node credentials, and a dedicated registered test node ID beginning
with `integration-`. Configure broker ACLs for that test account before running;
the test inserts and then deletes that node and its readings in the test database.
It does not clear broker state or use real node IDs:

```bash
export TEST_MQTT_URL='mqtt://localhost:1883'
export TEST_MQTT_USERNAME='<test-backend-user>'
read -rsp 'Test backend MQTT password: ' TEST_MQTT_PASSWORD; printf '\n'; export TEST_MQTT_PASSWORD
export TEST_NODE_ID='integration-local'
read -rsp 'Test node MQTT password: ' TEST_NODE_PASSWORD; printf '\n'; export TEST_NODE_PASSWORD
export TEST_MQTT_ISOLATED=true
bun run test:integration:mqtt
```

Supply those values through a local secret manager or prompt; do not commit them
or put real credentials in shell history. Database passwords should likewise be
provided using a secure local mechanism. The MQTT integration suite also requires
the `TEST_DATABASE_*` values above. All data/MQTT suites reject non-loopback
service URLs, and the MQTT suite refuses node IDs without the dedicated prefix.

Bun 1.4.5 coverage excludes source files not imported by the unit suite. The
configured 86% line/function thresholds honestly apply to files in Bun's measured
profile, not unimported files. `bun run test` additionally prints each source file
missing from that profile via `coverage/lcov.info`; it does not import application
entrypoints merely to inflate coverage. `bun run coverage:inventory` can rerun
that report after coverage has been generated. Integration scripts use a separate
Bun config without coverage.

This project was created using `bun init` in Bun v1.4.5. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Local Docker development

Docker Compose starts PostgreSQL 16, Mosquitto and the backend. The one-shot
`migrate` service applies Drizzle migrations after PostgreSQL is healthy and
must complete successfully before the backend starts. To apply migrations
explicitly, run `docker compose run --rm migrate`; then `docker compose up -d`
starts the stack. No database or broker credentials are committed.

Create a local `.env` and set `POSTGRES_PASSWORD` and `MQTT_PASSWORD` to
strong, distinct values. Restrict access to that file:

```sh
chmod 600 .env
```

Do not pass real passwords as command-line arguments or commit `.env`.
Compose interpolation may print values in `docker compose config`; do not run it
with real secrets when sharing or capturing output.

Create the broker password file interactively, so passwords are prompted rather
than included in shell history or command arguments:

```sh
docker run --rm -it -v "$PWD/docker/mosquitto:/mosquitto/config" \
  eclipse-mosquitto:2 mosquitto_passwd -c /mosquitto/config/password_file backend
docker run --rm -it -v "$PWD/docker/mosquitto:/mosquitto/config" \
  eclipse-mosquitto:2 mosquitto_passwd /mosquitto/config/password_file kho_A_01
```

Repeat the second command for each node. A node's MQTT username must equal its
registered node ID: the ACL limits it to publishing its own telemetry/status/
event and subscribing to its own cmd/config topics. Register the ID in the
`nodes` table separately after migration; Compose does not provision nodes or
create per-node credentials. Keep the password file local and backed up through
a secure channel. Recreate the broker after changing it:
`docker compose restart mosquitto`.

MQTT is plaintext in this local-only configuration. The broker and backend ports
bind to loopback by default (`127.0.0.1:1883` and `127.0.0.1:3000`). Nodes on
the same host can connect to `localhost:1883`. To permit nodes on a trusted LAN,
set `MQTT_BIND_ADDRESS` to the host's specific LAN address, not `0.0.0.0` unless
you intentionally accept exposure on every interface, and restrict access with
a firewall. Plaintext credentials/traffic are not safe on untrusted networks;
this Compose setup is not production TLS. `BACKEND_BIND_ADDRESS` can similarly
override the backend bind, and `MQTT_PORT` / `BACKEND_PORT` change host ports.
