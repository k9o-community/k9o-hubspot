/**
 * k9o-hubspot: the install's own settings and how a read of them is judged. A request body never supplies one of them.
 *
 * The read itself (`GET /@<project>/extensions/<slug>/config`, function/config-reader.ts) fails closed: any non-200 answer,
 * malformed or missing value, timeout or `needsReview` is `undefined`, and the caller refuses. There is no fallback to the
 * declared default.
 */

export const DEFAULT_RATE_LIMIT_PER_MINUTE = 100;
/** The bounds of `outbound_api_rate_limit_per_minute`; -1 means no ceiling. */
export const RATE_LIMIT_MIN = 1;
export const RATE_LIMIT_MAX = 100_000;

export type InstallSettings = {
  /** -1 = no ceiling. */
  readonly outboundApiRateLimitPerMinute: number;
  readonly emailSendOutboundEnabled: boolean;
};

export interface SettingsReader {
  read(): Promise<InstallSettings | undefined>;
}

/** The settings in an answer's `values`, or `undefined` when any one is missing or out of its declared bounds. */
export function parseSettings(v: Record<string, unknown>): InstallSettings | undefined {
  const rate = v["outbound_api_rate_limit_per_minute"];
  const email = v["email_send_outbound_enabled"];
  if (typeof rate !== "number" || !Number.isInteger(rate) || !(rate === -1 || (rate >= RATE_LIMIT_MIN && rate <= RATE_LIMIT_MAX))) return undefined;
  if (typeof email !== "boolean") return undefined;
  return { outboundApiRateLimitPerMinute: rate, emailSendOutboundEnabled: email };
}
