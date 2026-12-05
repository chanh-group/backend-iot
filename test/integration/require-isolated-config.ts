// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
function requireLocalTestDatabase(url: string, name: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${name} must be a valid PostgreSQL URL`);
  }
  const database = parsed.pathname.slice(1);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${name} must use PostgreSQL`);
  }
  if (!database.endsWith("_test")) {
    throw new Error(`Refusing integration test: ${name} database must end in _test`);
  }
  if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new Error(`${name} must point to a loopback-only isolated database`);
  }
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
export function requireAuthTestDatabase(): string {
  const url = Bun.env.AUTH_TEST_DATABASE_URL;
  if (
    !url ||
    Bun.env.AUTH_TEST_DATABASE_ISOLATED !== "true" ||
    Bun.env.AUTH_TEST_DATABASE_MIGRATED !== "true"
  ) {
    throw new Error(
      "Auth integration requires AUTH_TEST_DATABASE_URL, AUTH_TEST_DATABASE_ISOLATED=true, and AUTH_TEST_DATABASE_MIGRATED=true; provision and migrate a local isolated *_test database first",
    );
  }
  requireLocalTestDatabase(url, "AUTH_TEST_DATABASE_URL");
  return url;
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
export function requireDataTestDatabase(): string {
  const databaseUrl = Bun.env.TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    Bun.env.TEST_DATABASE_ISOLATED !== "true" ||
    Bun.env.TEST_DATABASE_MIGRATED !== "true"
  ) {
    throw new Error(
      "Database integration requires TEST_DATABASE_URL, TEST_DATABASE_ISOLATED=true, and TEST_DATABASE_MIGRATED=true; provision and migrate a local isolated *_test database first",
    );
  }
  requireLocalTestDatabase(databaseUrl, "TEST_DATABASE_URL");
  return databaseUrl;
}

// oxlint-disable-next-line func-style -- Keep this test-local helper declaration form.
export function requireDataAndMqttTestConfig() {
  const databaseUrl = Bun.env.TEST_DATABASE_URL;
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const mqttUrl = Bun.env.TEST_MQTT_URL;
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const backendUsername = Bun.env.TEST_MQTT_USERNAME;
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const backendPassword = Bun.env.TEST_MQTT_PASSWORD;
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const nodeId = Bun.env.TEST_NODE_ID;
  // oxlint-disable-next-line one-var -- Separate declarations preserve test setup/act/assert phases.
  const nodePassword = Bun.env.TEST_NODE_PASSWORD;
  if (
    !databaseUrl ||
    !mqttUrl ||
    !backendUsername ||
    !backendPassword ||
    !nodeId ||
    !nodePassword ||
    Bun.env.TEST_DATABASE_ISOLATED !== "true" ||
    Bun.env.TEST_DATABASE_MIGRATED !== "true" ||
    Bun.env.TEST_MQTT_ISOLATED !== "true"
  ) {
    throw new Error(
      "Integration requires TEST_DATABASE_URL, TEST_MQTT_URL, TEST_MQTT_USERNAME, TEST_MQTT_PASSWORD, TEST_NODE_ID, TEST_NODE_PASSWORD, TEST_DATABASE_ISOLATED=true, TEST_DATABASE_MIGRATED=true, and TEST_MQTT_ISOLATED=true; provision local isolated services and apply migrations first",
    );
  }
  requireLocalTestDatabase(databaseUrl, "TEST_DATABASE_URL");
  let broker: URL;
  try {
    broker = new URL(mqttUrl);
  } catch {
    throw new Error("TEST_MQTT_URL must be a valid local MQTT URL");
  }
  if (
    !["mqtt:", "mqtts:"].includes(broker.protocol) ||
    !["localhost", "127.0.0.1", "::1"].includes(broker.hostname) ||
    broker.username ||
    broker.password
  ) {
    throw new Error("TEST_MQTT_URL must use mqtt/mqtts on loopback without embedded credentials");
  }
  if (!nodeId.startsWith("integration-")) {
    throw new Error(
      "Refusing integration test: TEST_NODE_ID must use the dedicated integration- prefix",
    );
  }
  return {
    databaseUrl,
    mqttUrl,
    backendUsername,
    backendPassword,
    nodeId,
    nodePassword,
  };
}
