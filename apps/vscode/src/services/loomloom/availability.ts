/**
 * Release-level state of a LoomLoom surface.
 *
 * - `on` — normal.
 * - `read-only` — history, results and run refresh stay available; the host rejects
 *   new input changes, quotes, paid runs and creator writes.
 * - `off` — the entry point is hidden and the same writes are rejected.
 *
 * This module stays dependency-free so it can be unit tested without loading the
 * feature-flag provider; the flag lookup lives with the host wiring.
 */
import type { LoomLoomAvailability } from "@shared/loomloom"

export type { LoomLoomAvailability } from "@shared/loomloom"

export const BATCH_AVAILABILITY_ENV = "CLINE_LOOMLOOM_BATCH"
export const CREATOR_AVAILABILITY_ENV = "CLINE_LOOMLOOM_CREATOR"

const ON = new Set(["1", "true", "on"])
const OFF = new Set(["0", "false", "off"])
const READ_ONLY = new Set(["readonly", "read-only"])

const readOnlyPayload = (payload: unknown) => {
	if (typeof payload === "string") return READ_ONLY.has(payload.trim().toLowerCase())
	if (payload && typeof payload === "object") {
		const mode = (payload as { mode?: unknown }).mode
		return typeof mode === "string" && READ_ONLY.has(mode.trim().toLowerCase())
	}
	return false
}

/**
 * Only an explicit `false` or a `read-only` payload narrows a shipped surface.
 * A missing flag, an unknown payload or an unparsable override keeps it `on`, so
 * a flag-outage can never stop the feature by accident; stopping requires intent.
 *
 * `override` is the local support escape hatch (`CLINE_LOOMLOOM_BATCH=0`), read on
 * every call so a running extension can be stopped without a reload.
 */
export function availabilityFrom(payload: unknown, override?: string): LoomLoomAvailability {
	const forced = override?.trim().toLowerCase()
	if (forced) {
		if (ON.has(forced)) return "on"
		if (OFF.has(forced)) return "off"
		if (READ_ONLY.has(forced)) return "read-only"
	}
	if (payload === false) return "off"
	if (readOnlyPayload(payload)) return "read-only"
	return "on"
}
