# backend-iot

Install dependencies:

```bash
bun install
```

Run the server:

```bash
bun run index.ts
```

`GET /api/health` reports liveness only; it does not check PostgreSQL or MQTT.

## MQTT telemetry validation

`src/telemetry/validate.ts` is a standalone payload/topic validator; it is not
connected to MQTT ingestion or the database. It does not verify whether a node
is registered. Any future ingest path must check registration before accepting
or persisting telemetry, and must not create unknown nodes implicitly.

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

This project was created using `bun init` in Bun v1.4.5. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
