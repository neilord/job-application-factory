import type { z } from "zod";
import { JafError } from "./errors.js";

export function validate<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new JafError(
    "INVALID_INPUT",
    `Invalid ${label}.`,
    result.error.issues.map(({ path, message }) => ({
      path: path.join("."),
      message,
    })),
  );
}
