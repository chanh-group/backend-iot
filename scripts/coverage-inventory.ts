import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory()
        ? filesUnder(path)
        : entry.isFile() && entry.name.endsWith(".ts")
          ? [path]
          : [];
    }),
  );
  return nested.flat();
}

export async function findUncoveredSourceFiles(
  sourceDirectory: string,
  lcovPath: string,
): Promise<string[]> {
  const [sourceFiles, lcov] = await Promise.all([
    filesUnder(sourceDirectory),
    readFile(lcovPath, "utf8"),
  ]);
  const coveredFiles = new Set(
    [...lcov.matchAll(/^SF:(.+)$/gm)].map((match) => resolve(match[1]!)),
  );
  return sourceFiles
    .filter((file) => !coveredFiles.has(file))
    .map((file) => relative(resolve(sourceDirectory, ".."), file))
    .sort();
}

if (import.meta.main) {
  const missing = await findUncoveredSourceFiles(
    resolve("src"),
    resolve("coverage/lcov.info"),
  );
  if (missing.length === 0) {
    console.log("Every src/*.ts file appears in Bun's coverage profile.");
  } else {
    console.log("Source files absent from Bun's coverage profile:");
    for (const file of missing) console.log(`- ${file}`);
    console.log(
      "These files were not loaded by the unit suite; coverage thresholds apply only to files Bun measured.",
    );
  }
}
