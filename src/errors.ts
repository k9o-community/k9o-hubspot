/**
 * k9o-hubspot: extension-emitted error codes.
 *
 * The `HUBSPOT_*` codes are the extension's own (namespace boundary Rule 2). The platform's `K9O_*` codes
 * (`K9O_STATE_CONFLICT`, `K9O_FEATURE_DISABLED`, `K9O_RATE_LIMITED`, `K9O_UPSTREAM_UNAVAILABLE`, `K9O_VALIDATION_ERROR`)
 * are used here with their platform meaning and are not redefined.
 */

export const HUBSPOT_ERROR_CODE = {
  /** HubSpot answered 429 or 503. */
  API_RATE_LIMITED: "HUBSPOT_API_RATE_LIMITED",
  /** HubSpot answered 404: the record does not exist. */
  ENTITY_NOT_FOUND: "HUBSPOT_ENTITY_NOT_FOUND",
} as const satisfies Record<string, `HUBSPOT_${string}`>;

export type HubspotErrorCode = (typeof HUBSPOT_ERROR_CODE)[keyof typeof HUBSPOT_ERROR_CODE];

/** HTTP status paired with each code. */
export const HUBSPOT_ERROR_HTTP_STATUS: Record<HubspotErrorCode, number> = {
  HUBSPOT_API_RATE_LIMITED: 503,
  HUBSPOT_ENTITY_NOT_FOUND: 404,
};
