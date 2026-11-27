import os from "node:os"
import path from "node:path"

export const CLINE_USER_DATA_DIR_ENV = "CLINE_USER_DATA_DIR"

export function getConfiguredUserDataRoot(): string | undefined {
	const root = process.env[CLINE_USER_DATA_DIR_ENV]?.trim()
	return root ? path.resolve(root) : undefined
}

export function resolveClineHomePath(): string {
	return getConfiguredUserDataRoot() ?? path.join(os.homedir(), ".cline")
}

export function getCustomVscodeStoragePath(...segments: string[]): string | undefined {
	const root = getConfiguredUserDataRoot()
	return root ? path.resolve(root, "vscode-storage", ...segments) : undefined
}
