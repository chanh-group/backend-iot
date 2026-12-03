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

Available checks and formatting:

```bash
bun run test
bun run typecheck
bun run fmt --check
bun run lint
```

This project was created using `bun init` in Bun v1.4.5. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
