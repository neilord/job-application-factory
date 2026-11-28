export const exitCodes = {
  INTERNAL: 1,
  DATABASE: 1,
  USAGE: 2,
  INVALID_INPUT: 2,
  INVALID_CONFIG: 2,
  NOT_FOUND: 3,
  CONFLICT: 3,
  STOPPED: 4,
  DOCTOR_FAILED: 5,
  DISCOVERY: 6,
  BROWSER: 7,
  REHEARSAL: 8,
} as const;

export type ErrorCode = keyof typeof exitCodes;

export class JafError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "JafError";
  }
}
