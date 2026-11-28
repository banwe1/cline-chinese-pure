import { constants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"

export interface UserDataLocations {
	userFiles: string
	data: string
	tasks: string
	checkpoints: string
	extensionSettings: string
	extensionState: string
	loomLoom: string
	clineHooks: string
	clineSkills: string
}

export interface UserDataMigrationEntry {
	sourcePath: string
	targetPath: string
}

const WORKTREES_DIRECTORY_NAME = "Worktrees"

export function getCustomUserDataLocations(root: string): UserDataLocations {
	return {
		userFiles: path.join(root, "Cline"),
		data: path.join(root, "data"),
		tasks: path.join(root, "vscode-storage", "tasks"),
		checkpoints: path.join(root, "vscode-storage", "checkpoints"),
		extensionSettings: path.join(root, "vscode-storage", "settings"),
		extensionState: path.join(root, "vscode-storage", "state"),
		loomLoom: path.join(root, "vscode-storage", "loomloom"),
		clineHooks: path.join(root, "hooks"),
		clineSkills: path.join(root, "skills"),
	}
}

function isSameOrChildPath(parentPath: string, childPath: string): boolean {
	const relativePath = path.relative(parentPath, childPath)
	return relativePath === "" || (!relativePath.startsWith(`..${path.sep}`) && relativePath !== ".." && !path.isAbsolute(relativePath))
}

async function pathExists(filePath: string): Promise<boolean> {
	try {
		await fs.lstat(filePath)
		return true
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return false
		}
		throw error
	}
}

async function directoryHasEntries(directoryPath: string): Promise<boolean> {
	try {
		return (await fs.readdir(directoryPath)).length > 0
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code
		if (code === "ENOENT") {
			return false
		}
		// A file at the Worktrees path is also unsafe to move.
		if (code === "ENOTDIR") {
			return true
		}
		throw error
	}
}

async function getPathIdentity(filePath: string): Promise<string | undefined> {
	if (!filePath.trim()) {
		return undefined
	}
	try {
		const stats = await fs.stat(filePath)
		// inode/device identity catches case-insensitive aliases and symlinks
		// on the common filesystems. Fall back to realpath for filesystems that
		// do not expose a usable inode (for example some Windows/FAT mounts).
		if (stats.ino !== 0) {
			return `inode:${stats.dev}:${stats.ino}`
		}
		const realPath = path.normalize(await fs.realpath(filePath))
		return `real:${process.platform === "win32" ? realPath.toLowerCase() : realPath}`
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return undefined
		}
		throw error
	}
}

/**
 * True when two existing paths resolve to the same directory. This prevents a
 * case-only rename or a symlink/junction from being treated as a real move:
 * `cleanupMigratedUserData` removes the source after verification, so treating
 * the same directory as two different roots would delete the target too.
 */
export async function pathsReferToSameDirectory(left: string, right: string): Promise<boolean> {
	if (!left.trim() || !right.trim()) {
		return false
	}
	const [leftIdentity, rightIdentity] = await Promise.all([getPathIdentity(left), getPathIdentity(right)])
	return leftIdentity !== undefined && leftIdentity === rightIdentity
}

/**
 * Refuse to migrate data that would break worktrees or move the workspace that
 * is currently open. `copyUserDataLocations` deletes its sources after
 * verification, so an open worktree under `Documents/Cline/Worktrees` would be
 * copied and then removed while git still points at the old path.
 */
export async function assertUserDataMigrationIsSafe(
	source: UserDataLocations,
	workspacePaths: ReadonlyArray<string> = [],
): Promise<void> {
	const worktreesPath = path.join(source.userFiles, WORKTREES_DIRECTORY_NAME)
	if (await directoryHasEntries(worktreesPath)) {
		throw new Error(
			`检测到 ${worktreesPath} 下已有 Worktrees。为避免破坏现有 git worktree，已取消迁移；请先手动移动或删除该目录后重试。`,
		)
	}

	for (const workspacePath of workspacePaths) {
		const resolvedWorkspace = path.resolve(workspacePath)
		for (const sourcePath of Object.values(source)) {
			if (isSameOrChildPath(path.resolve(sourcePath), resolvedWorkspace)) {
				throw new Error(
					`当前工作区位于待迁移目录内（${resolvedWorkspace}），已取消迁移以避免移动正在使用的文件。请先关闭该工作区或选择其他数据目录。`,
				)
			}
		}
	}
}

async function copyFileWithoutOverwriting(sourcePath: string, targetPath: string, mode: number): Promise<void> {
	await fs.mkdir(path.dirname(targetPath), { recursive: true })
	const tempPath = `${targetPath}.cline-migration-${process.pid}-${Math.random().toString(36).slice(2)}`
	try {
		await fs.copyFile(sourcePath, tempPath, constants.COPYFILE_EXCL)
		await fs.chmod(tempPath, mode & 0o777)
		try {
			await fs.link(tempPath, targetPath)
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await pathExists(targetPath))) {
				throw error
			}
			const targetStats = await fs.lstat(targetPath)
			if (!targetStats.isFile()) {
				throw new Error(`Conflicting user data exists at ${targetPath}`)
			}
			const [sourceContents, targetContents] = await Promise.all([fs.readFile(sourcePath), fs.readFile(targetPath)])
			if (!sourceContents.equals(targetContents)) {
				throw new Error(`Conflicting user data exists at ${targetPath}`)
			}
			await fs.chmod(targetPath, mode & 0o777)
		}
	} finally {
		await fs.rm(tempPath, { force: true })
	}
}

async function copyWithoutOverwriting(sourcePath: string, targetPath: string): Promise<void> {
	const sourceStats = await fs.lstat(sourcePath)
	if (await pathExists(targetPath)) {
		const targetStats = await fs.lstat(targetPath)
		if (sourceStats.isSymbolicLink() || targetStats.isSymbolicLink()) {
			if (sourceStats.isSymbolicLink() && targetStats.isSymbolicLink()) {
				const [sourceTarget, existingTarget] = await Promise.all([fs.readlink(sourcePath), fs.readlink(targetPath)])
				if (sourceTarget === existingTarget) {
					return
				}
			}
			throw new Error(`Conflicting user data exists at ${targetPath}`)
		}
		if (sourceStats.isDirectory() && targetStats.isDirectory()) {
			for (const entry of await fs.readdir(sourcePath)) {
				await copyWithoutOverwriting(path.join(sourcePath, entry), path.join(targetPath, entry))
			}
			return
		}
		if (sourceStats.isFile() && targetStats.isFile()) {
			const [sourceContents, targetContents] = await Promise.all([fs.readFile(sourcePath), fs.readFile(targetPath)])
			if (sourceContents.equals(targetContents)) {
				await fs.chmod(targetPath, sourceStats.mode & 0o777)
				return
			}
		}
		throw new Error(`Conflicting user data exists at ${targetPath}`)
	}

	if (sourceStats.isDirectory()) {
		await fs.mkdir(targetPath, { recursive: true })
		for (const entry of await fs.readdir(sourcePath)) {
			await copyWithoutOverwriting(path.join(sourcePath, entry), path.join(targetPath, entry))
		}
		return
	}
	if (sourceStats.isSymbolicLink()) {
		await fs.mkdir(path.dirname(targetPath), { recursive: true })
		await fs.symlink(await fs.readlink(sourcePath), targetPath)
		return
	}
	if (sourceStats.isFile()) {
		await copyFileWithoutOverwriting(sourcePath, targetPath, sourceStats.mode)
		return
	}
	throw new Error(`Unsupported user data entry at ${sourcePath}`)
}

async function verifySameContents(sourcePath: string, targetPath: string): Promise<void> {
	const sourceStats = await fs.lstat(sourcePath)
	const targetStats = await fs.lstat(targetPath)
	if (sourceStats.isSymbolicLink() && targetStats.isSymbolicLink()) {
		const [sourceTarget, existingTarget] = await Promise.all([fs.readlink(sourcePath), fs.readlink(targetPath)])
		if (sourceTarget === existingTarget) {
			return
		}
	}
	if (sourceStats.isDirectory() && targetStats.isDirectory()) {
		const [sourceEntries, targetEntries] = await Promise.all([fs.readdir(sourcePath), fs.readdir(targetPath)])
		for (const entry of sourceEntries) {
			if (!targetEntries.includes(entry)) {
				throw new Error(`User data verification failed: ${path.join(targetPath, entry)} is missing`)
			}
			await verifySameContents(path.join(sourcePath, entry), path.join(targetPath, entry))
		}
		return
	}
	if (sourceStats.isFile() && targetStats.isFile()) {
		const [sourceContents, targetContents] = await Promise.all([fs.readFile(sourcePath), fs.readFile(targetPath)])
		if (sourceContents.equals(targetContents)) {
			return
		}
	}
	throw new Error(`User data verification failed for ${targetPath}`)
}

export async function copyUserDataLocations(source: UserDataLocations, target: UserDataLocations): Promise<UserDataMigrationEntry[]> {
	const candidateEntries = (Object.keys(source) as Array<keyof UserDataLocations>)
		.map((key) => ({ sourcePath: source[key], targetPath: target[key] }))
		.filter(({ sourcePath, targetPath }) => path.resolve(sourcePath) !== path.resolve(targetPath))

	const entries: UserDataMigrationEntry[] = []
	for (const entry of candidateEntries) {
		if (await pathsReferToSameDirectory(entry.sourcePath, entry.targetPath)) {
			continue
		}
		entries.push(entry)
	}

	for (const { sourcePath, targetPath } of entries) {
		if (isSameOrChildPath(sourcePath, targetPath) || isSameOrChildPath(targetPath, sourcePath)) {
			throw new Error(`Cannot migrate overlapping user data paths: ${sourcePath} and ${targetPath}`)
		}
	}

	const existingEntries: typeof entries = []
	for (const entry of entries) {
		if (await pathExists(entry.sourcePath)) {
			const stats = await fs.lstat(entry.sourcePath)
			if (!stats.isDirectory()) {
				throw new Error(`User data source is not a directory: ${entry.sourcePath}`)
			}
			existingEntries.push(entry)
		}
	}

	for (const { sourcePath, targetPath } of existingEntries) {
		await copyWithoutOverwriting(sourcePath, targetPath)
	}
	for (const { sourcePath, targetPath } of existingEntries) {
		await verifySameContents(sourcePath, targetPath)
	}

	return existingEntries
}

export async function cleanupMigratedUserData(entries: UserDataMigrationEntry[]): Promise<string[]> {
	const cleanupFailures: string[] = []
	for (const { sourcePath, targetPath } of entries) {
		try {
			if (!(await pathExists(sourcePath))) {
				continue
			}
			await verifySameContents(sourcePath, targetPath)
			await fs.rm(sourcePath, { recursive: true })
		} catch (error) {
			cleanupFailures.push(`${sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
		}
	}
	return cleanupFailures
}

export async function migrateUserDataLocations(
	source: UserDataLocations,
	target: UserDataLocations,
	workspacePaths: ReadonlyArray<string> = [],
): Promise<string[]> {
	await assertUserDataMigrationIsSafe(source, workspacePaths)
	const entries = await copyUserDataLocations(source, target)
	return cleanupMigratedUserData(entries)
}
