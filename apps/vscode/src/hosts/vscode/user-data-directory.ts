import fs from "node:fs/promises"
import path from "node:path"
import * as vscode from "vscode"
import { getDocumentsPath } from "@/core/storage/documents-path"
import { resolveDataDirFromEnv } from "@/shared/storage/storage-context"
import { CLINE_USER_DATA_DIR_ENV, resolveClineHomePath } from "@/shared/storage/user-data-path"
import { Logger } from "@/shared/services/Logger"
import {
	assertUserDataMigrationIsSafe,
	cleanupMigratedUserData,
	copyUserDataLocations,
	getCustomUserDataLocations,
	pathsReferToSameDirectory,
	type UserDataLocations,
} from "./user-data-migration"

const USER_DATA_PATH_SETTING = "userDataPath"
const ACTIVE_USER_DATA_ROOT_KEY = "__clineActiveUserDataRoot"
const PENDING_USER_DATA_MIGRATION_KEY = "__clinePendingUserDataMigration"
const CONFIG_SECTION = "cline-chinese-pure"
const CONFIRM_MIGRATION = "确认迁移并重载"
const originalDataDirectoryEnvironment = {
	userDataDir: process.env[CLINE_USER_DATA_DIR_ENV],
	clineDir: process.env.CLINE_DIR,
	clineDataDir: process.env.CLINE_DATA_DIR,
}

interface PendingMigration {
	fromRoot: string
	toRoot: string
}

function normalizeRoot(root: string | undefined): string {
	return root?.trim() ? path.resolve(root.trim()) : ""
}

function rootsEqual(left: string, right: string): boolean {
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function getMigrationState<T>(context: vscode.ExtensionContext, key: string): T | undefined {
	// biome-ignore lint/plugin: Migration markers must persist before StateManager is initialized.
	return context.globalState.get<T>(key)
}

function updateMigrationState(context: vscode.ExtensionContext, key: string, value: unknown): Thenable<void> {
	// biome-ignore lint/plugin: Migration markers must persist before StateManager is initialized.
	return context.globalState.update(key, value)
}

function getConfiguredRoot(): string {
	const configured = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>(USER_DATA_PATH_SETTING)
	return normalizeRoot(typeof configured === "string" ? configured : undefined)
}

function getSavedRoot(context: vscode.ExtensionContext): string {
	return normalizeRoot(getMigrationState<string>(context, ACTIVE_USER_DATA_ROOT_KEY))
}

function getPendingMigration(context: vscode.ExtensionContext): PendingMigration | undefined {
	const pending = getMigrationState<PendingMigration>(context, PENDING_USER_DATA_MIGRATION_KEY)
	if (!pending || typeof pending.fromRoot !== "string" || typeof pending.toRoot !== "string") {
		return undefined
	}
	return {
		fromRoot: normalizeRoot(pending.fromRoot),
		toRoot: normalizeRoot(pending.toRoot),
	}
}

async function getDefaultLocations(context: vscode.ExtensionContext): Promise<UserDataLocations> {
	const documentsPath = await getDocumentsPath()
	const clineHomePath = resolveClineHomePath()
	const vscodeStoragePath = context.globalStorageUri.fsPath
	return {
		userFiles: path.join(documentsPath, "Cline"),
		data: resolveDataDirFromEnv(),
		tasks: path.join(vscodeStoragePath, "tasks"),
		checkpoints: path.join(vscodeStoragePath, "checkpoints"),
		extensionSettings: path.join(vscodeStoragePath, "settings"),
		extensionState: path.join(vscodeStoragePath, "state"),
		loomLoom: path.join(vscodeStoragePath, "loomloom"),
		clineHooks: path.join(clineHomePath, "hooks"),
		clineSkills: path.join(clineHomePath, "skills"),
	}
}

async function getLocations(context: vscode.ExtensionContext, root: string): Promise<UserDataLocations> {
	if (root) {
		return getCustomUserDataLocations(root)
	}
	return getDefaultLocations(context)
}

async function restoreConfiguredRoot(root: string): Promise<void> {
	await vscode.workspace.getConfiguration(CONFIG_SECTION).update(
		USER_DATA_PATH_SETTING,
		root || undefined,
		vscode.ConfigurationTarget.Global,
	)
}

function applyConfiguredRoot(root: string): void {
	if (root) {
		process.env[CLINE_USER_DATA_DIR_ENV] = root
		process.env.CLINE_DIR = root
		process.env.CLINE_DATA_DIR = path.join(root, "data")
		return
	}

	for (const [key, value] of [
		[CLINE_USER_DATA_DIR_ENV, originalDataDirectoryEnvironment.userDataDir],
		["CLINE_DIR", originalDataDirectoryEnvironment.clineDir],
		["CLINE_DATA_DIR", originalDataDirectoryEnvironment.clineDataDir],
	] as const) {
		if (value === undefined) {
			delete process.env[key]
		} else {
			process.env[key] = value
		}
	}
}

async function confirmMigration(fromRoot: string, toRoot: string): Promise<boolean> {
	const fromDescription = fromRoot || "当前默认存储位置"
	const toDescription = toRoot || "系统默认存储位置"
	const answer = await vscode.window.showWarningMessage(
		`Cline 用户数据保存位置将从“${fromDescription}”切换到“${toDescription}”。继续后会迁移用户文件、设置和密钥、任务记录及检查点，并重载 VS Code。`,
		{ modal: true },
		CONFIRM_MIGRATION,
		"取消",
	)
	return answer === CONFIRM_MIGRATION
}

async function getMigrationLocations(
	context: vscode.ExtensionContext,
	fromRoot: string,
	toRoot: string,
): Promise<{ source: UserDataLocations; target: UserDataLocations }> {
	const [source, target] = await Promise.all([getLocations(context, fromRoot), getLocations(context, toRoot)])
	return { source, target }
}

export async function initializeUserDataDirectory(context: vscode.ExtensionContext): Promise<void> {
	const configuredRoot = getConfiguredRoot()
	const savedRootValue = getMigrationState<string>(context, ACTIVE_USER_DATA_ROOT_KEY)
	const savedRoot = getSavedRoot(context)
	const pending = getPendingMigration(context)
	const pendingMatches = pending ? rootsEqual(pending.toRoot, configuredRoot) : false
	const fromRoot = pendingMatches && pending ? pending.fromRoot : savedRoot
	const changed =
		!!pendingMatches ||
		(savedRootValue === undefined ? configuredRoot.length > 0 : !rootsEqual(savedRoot, configuredRoot))

	if (changed && (await pathsReferToSameDirectory(fromRoot, configuredRoot))) {
		// A case-only rename or a symlink/junction can make two different
		// strings refer to the same directory. Do not migrate in that case:
		// cleanup would remove the target along with the source.
		applyConfiguredRoot(configuredRoot)
		await updateMigrationState(context, ACTIVE_USER_DATA_ROOT_KEY, configuredRoot)
		if (pending) {
			await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
		}
		return
	}

	if (!changed) {
		applyConfiguredRoot(configuredRoot)
		await updateMigrationState(context, ACTIVE_USER_DATA_ROOT_KEY, configuredRoot)
		if (pending) {
			await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
		}
		return
	}

	const confirmed =
		!!pendingMatches ||
		(await confirmMigration(fromRoot, configuredRoot).catch((error) => {
			Logger.error("Failed to confirm the Cline user data migration:", error)
			return false
		}))
	if (!confirmed) {
		await restoreConfiguredRoot(savedRoot)
		await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
		applyConfiguredRoot(savedRoot)
		return
	}

	try {
		const configuredSetting = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>(USER_DATA_PATH_SETTING)?.trim()
		if (configuredSetting && !path.isAbsolute(configuredSetting)) {
			throw new Error("请输入绝对路径作为 Cline 用户数据目录。")
		}
		if (configuredRoot && rootsEqual(configuredRoot, path.parse(configuredRoot).root)) {
			throw new Error("请选择一个文件夹作为 Cline 用户数据目录，而不是磁盘根目录。")
		}
		await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, { fromRoot, toRoot: configuredRoot })
		if (configuredRoot) {
			await fs.mkdir(configuredRoot, { recursive: true })
		}
		const { source, target } = await getMigrationLocations(context, fromRoot, configuredRoot)
		const workspacePaths =
			vscode.workspace.workspaceFolders
				?.map((folder) => folder.uri.fsPath)
				.filter((workspacePath) => workspacePath.trim().length > 0) ?? []
		await assertUserDataMigrationIsSafe(source, workspacePaths)
		const copiedEntries = await copyUserDataLocations(source, target)
		await updateMigrationState(context, ACTIVE_USER_DATA_ROOT_KEY, configuredRoot)
		applyConfiguredRoot(configuredRoot)
		const cleanupFailures = await cleanupMigratedUserData(copiedEntries)
		try {
			await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
		} catch (error) {
			Logger.error("Failed to clear the pending Cline user data migration marker:", error)
		}
		if (cleanupFailures.length > 0) {
			Logger.warn(`User data was migrated, but some old directories could not be removed: ${cleanupFailures.join("; ")}`)
			void vscode.window.showWarningMessage(
				`Cline 用户数据已迁移，但有 ${cleanupFailures.length} 个旧目录未能清理。旧数据已保留，请检查扩展日志。`,
			)
		} else {
			void vscode.window.showInformationMessage("Cline 用户数据迁移完成。")
		}
	} catch (error) {
		Logger.error("Failed to migrate Cline user data:", error)
		try {
			await restoreConfiguredRoot(savedRoot)
		} catch (restoreError) {
			Logger.error("Failed to restore the previous Cline user data path setting:", restoreError)
		}
		try {
			await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
		} catch (clearError) {
			Logger.error("Failed to clear the pending Cline user data migration marker:", clearError)
		}
		applyConfiguredRoot(savedRoot)
		const detail = error instanceof Error ? error.message : String(error)
		void vscode.window.showErrorMessage(`Cline 用户数据迁移失败，已继续使用原保存位置。原数据未删除。${detail}`)
	}
}

export function registerUserDataPathChangeHandler(context: vscode.ExtensionContext): vscode.Disposable {
	return vscode.workspace.onDidChangeConfiguration((event) => {
		if (!event.affectsConfiguration(`${CONFIG_SECTION}.${USER_DATA_PATH_SETTING}`)) {
			return
		}

		void (async () => {
			const fromRoot = getSavedRoot(context)
			const toRoot = getConfiguredRoot()
			if (rootsEqual(fromRoot, toRoot) || (await pathsReferToSameDirectory(fromRoot, toRoot))) {
				return
			}

			if (!(await confirmMigration(fromRoot, toRoot))) {
				await restoreConfiguredRoot(fromRoot)
				return
			}

			await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, { fromRoot, toRoot })
			await vscode.commands.executeCommand("workbench.action.reloadWindow")
		})().catch(async (error) => {
			Logger.error("Failed to prepare Cline user data migration:", error)
			try {
				await updateMigrationState(context, PENDING_USER_DATA_MIGRATION_KEY, undefined)
			} catch (clearError) {
				Logger.error("Failed to clear the pending Cline user data migration marker:", clearError)
			}
			await restoreConfiguredRoot(getSavedRoot(context)).catch((restoreError) => {
				Logger.error("Failed to restore the previous Cline user data path setting:", restoreError)
			})
			const detail = error instanceof Error ? error.message : String(error)
			void vscode.window.showErrorMessage(`无法切换 Cline 用户数据保存位置：${detail}`)
		})
	})
}
