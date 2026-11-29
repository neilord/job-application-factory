import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

it.each(["tsconfig.json", "tsconfig.build.json"])(
  "checks dependency declarations with %s",
  (name) => {
    const config = ts.getParsedCommandLineOfConfigFile(
      fileURLToPath(new URL(`../${name}`, import.meta.url)),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(diagnostic) {
          throw new Error(
            ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
          );
        },
      },
    );
    expect(config?.errors).toEqual([]);
    expect(config?.options.skipLibCheck ?? false).toBe(false);
  },
);
