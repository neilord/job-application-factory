import type { AgentPermission } from "../agents/run.js";
import type { PreferencesConfig } from "../config/index.js";

export type WorkerSettings = Omit<
  PreferencesConfig["workers"],
  "permission"
> & {
  permission: AgentPermission;
  awaiting_code_max_retries?: number;
  drain_grace_minutes?: number;
  log_transcripts?: boolean;
};

export const defaultVerificationRetries = 2;
export const defaultDrainGraceMinutes = 10;
