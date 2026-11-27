import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

function originDirectory(cache: string, origin: string): string {
  return join(
    cache,
    "retry-after",
    createHash("sha256").update(origin).digest("hex"),
  );
}

export async function readRetryAfter(
  cache: string,
  origin: string,
): Promise<number> {
  const directory = originDirectory(cache, origin);
  const entries = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const now = Date.now();
  let latest = 0;
  for (const entry of entries) {
    if (!/^\d{1,16}$/u.test(entry)) continue;
    const expires = Number(entry);
    if (expires > now) latest = Math.max(latest, expires);
    else await rm(join(directory, entry), { force: true });
  }
  return latest;
}

export async function saveRetryAfter(
  cache: string,
  origin: string,
  until: number,
) {
  if (until <= Date.now()) return;
  const directory = originDirectory(cache, origin);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Separate deadlines let concurrent invocations preserve the longest hold.
  await writeFile(join(directory, String(until)), "", { mode: 0o600 });
}
