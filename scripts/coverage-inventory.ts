import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

const filesUnder = async (directory: string): Promise<string[]> => {
    const entries = await readdir(directory, { withFileTypes: true }),
      nested = await Promise.all(
        entries.map((entry) => {
          const path = resolve(directory, entry.name);
          if (entry.isDirectory()) {
            return filesUnder(path);
          }
          if (entry.isFile() && entry.name.endsWith(".ts")) {
            return [path];
          }
          return [];
        }),
      );
    return nested.flat();
  },
  findUncoveredSourceFiles = async (
    sourceDirectory: string,
    lcovPath: string,
  ): Promise<string[]> => {
    const [sourceFiles, lcov] = await Promise.all([
        filesUnder(sourceDirectory),
        readFile(lcovPath, "utf8"),
      ]),
      coveredFiles = new Set(
        [...lcov.matchAll(/^SF:(?<source>.+)$/gm)].flatMap((match) =>
          match.groups?.source === undefined ? [] : [resolve(match.groups.source)],
        ),
      );
    return sourceFiles
      .filter((file) => !coveredFiles.has(file))
      .map((file) => relative(resolve(sourceDirectory, ".."), file))
      .sort();
  };

export { findUncoveredSourceFiles };

if (import.meta.main) {
  const missing = await findUncoveredSourceFiles(resolve("src"), resolve("coverage/lcov.info"));
  if (missing.length === 0) {
    process.stdout.write("Every src/*.ts file appears in Bun's coverage profile.\n");
  } else {
    process.stdout.write("Source files absent from Bun's coverage profile:\n");
    for (const file of missing) {
      process.stdout.write(`- ${file}\n`);
    }
    process.stdout.write(
      "These files were not loaded by the unit suite; coverage thresholds apply only to files Bun measured.\n",
    );
  }
}
