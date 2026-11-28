import type { FeatureFlagPayload } from "@/services/feature-flags/providers/IFeatureFlagsProvider"

export enum FeatureFlag {
	WORKTREES = "worktree-exp",
	// Feature flag for showing the new onboarding flow or old welcome view.
	ONBOARDING_MODELS = "onboarding_models",
	// Feature flag for remote banner service
	REMOTE_BANNERS = "remote-banners",
	// Feature flag payload (milliseconds) controlling remote banner cache TTL
	EXTENSION_REMOTE_BANNERS_TTL = "extension_remote_banners_ttl",
	// Feature flag for DB-backed welcome banners (What's New modal)
	// When off, hardcoded welcome items are shown instead
	REMOTE_WELCOME_BANNERS = "remote-welcome-banners",
	// Rollout flag for Cline provider model sourcing:
	// off => OpenRouter model list, on => Cline endpoint model list.
	EXTENSION_CLINE_MODELS_ENDPOINT = "extension_cline_models_endpoint",
	// Rollout flag for fetching recommended Cline models from the upstream endpoint.
	CLINE_RECOMMENDED_MODELS_UPSTREAM = "cline_recommended_models_upstream",
	// Use the websocket mode for OpenAI native Responses API format
	OPENAI_RESPONSES_WEBSOCKET_MODE = "openai-responses-websocket-mode",
	// Rollout flag for Cline Cloud sessions (run a task in a hosted sandbox)
	CLOUD_SESSIONS = "ext-cloud-sessions",
	// Release kill switch for the LoomLoom Batch buyer surface. On by default;
	// set it to false (or a `read-only` payload) to stop new quotes and paid runs.
	LOOMLOOM_BATCH = "loomloom-batch",
	// Release kill switch for the LoomLoom creator surface. On by default;
	// set it to false to stop new versions, private test runs and publish requests.
	LOOMLOOM_CREATOR = "loomloom-creator",
}

export const FeatureFlagDefaultValue: Partial<Record<FeatureFlag, FeatureFlagPayload>> = {
	[FeatureFlag.WORKTREES]: false,
	[FeatureFlag.ONBOARDING_MODELS]: process.env.E2E_TEST === "true" ? { models: {} } : undefined,
	[FeatureFlag.REMOTE_BANNERS]: process.env.E2E_TEST === "true" || process.env.IS_DEV === "true",
	[FeatureFlag.EXTENSION_REMOTE_BANNERS_TTL]: 24 * 60 * 60 * 1000,
	[FeatureFlag.REMOTE_WELCOME_BANNERS]: process.env.E2E_TEST === "true" || process.env.IS_DEV === "true",
	[FeatureFlag.EXTENSION_CLINE_MODELS_ENDPOINT]: false,
	[FeatureFlag.CLINE_RECOMMENDED_MODELS_UPSTREAM]: false,
	[FeatureFlag.OPENAI_RESPONSES_WEBSOCKET_MODE]: false,
	[FeatureFlag.CLOUD_SESSIONS]: false,
	// Kill switches default on. `getFlagPayload` falls back to these values, so a
	// flag that does not exist in PostHog yet cannot hide a shipped surface.
	[FeatureFlag.LOOMLOOM_BATCH]: true,
	[FeatureFlag.LOOMLOOM_CREATOR]: true,
}

export const FEATURE_FLAGS = Object.values(FeatureFlag)
