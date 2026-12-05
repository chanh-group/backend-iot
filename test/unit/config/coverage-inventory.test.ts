import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { findUncoveredSourceFiles } from "../../../scripts/coverage-inventory.ts";

let fixture: string | undefined;

afterEach(async () => {
  if (fixture) {
    await rm(fixture, { recursive: true, force: true });
  }
  fixture = undefined;
});

test("reports every source file absent from the coverage profile", async () => {
  fixture = await mkdtemp(resolve(tmpdir(), "iot-coverage-inventory-"));
  const source = resolve(fixture, "src"),
    coverage = resolve(fixture, "coverage");
  await mkdir(source, { recursive: true });
  await mkdir(resolve(source, "nested"));
  await mkdir(coverage);
  await writeFile(resolve(source, "covered.ts"), "export {};\n");
  await writeFile(resolve(source, "nested", "uncovered.ts"), "export {};\n");
  await writeFile(
    resolve(coverage, "lcov.info"),
    `TN:\nSF:${resolve(source, "covered.ts")}\nend_of_record\n`,
  );

  expect(await findUncoveredSourceFiles(source, resolve(coverage, "lcov.info"))).toEqual([
    "src/nested/uncovered.ts",
  ]);
});
