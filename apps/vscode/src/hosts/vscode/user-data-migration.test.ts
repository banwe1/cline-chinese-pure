import { afterEach, describe, expect, it } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
	assertUserDataMigrationIsSafe,
	copyUserDataLocations,
	getCustomUserDataLocations,
	migrateUserDataLocations,
	pathsReferToSameDirectory,
} from "./user-data-migration"

describe("user data migration", () => {
	let tempDir: string | undefined

	afterEach(async () => {
		if (tempDir) {
			await fs.rm(tempDir, { recursive: true, force: true })
			tempDir = undefined
		}
	})

	async function createLocations(): Promise<{
		source: ReturnType<typeof getCustomUserDataLocations>
		target: ReturnType<typeof getCustomUserDataLocations>
	}> {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cline-user-data-migration-"))
		return {
			source: getCustomUserDataLocations(path.join(tempDir, "source")),
			target: getCustomUserDataLocations(path.join(tempDir, "target")),
		}
	}

	it("moves all populated categories after copying and verifying their contents", async () => {
		const { source, target } = await createLocations()
		const originalFile = path.join(source.userFiles, "Rules", "custom.md")
		const taskFile = path.join(source.tasks, "task-1", "ui_messages.json")
		const taskHistoryFile = path.join(source.extensionState, "taskHistory.json")
		await fs.mkdir(path.dirname(originalFile), { recursive: true })
		await fs.mkdir(path.dirname(taskFile), { recursive: true })
		await fs.mkdir(path.dirname(taskHistoryFile), { recursive: true })
		await fs.writeFile(originalFile, "rule")
		await fs.writeFile(taskFile, "messages")
		await fs.writeFile(taskHistoryFile, "history")

		const cleanupFailures = await migrateUserDataLocations(source, target)

		expect(cleanupFailures).toEqual([])
		expect(await fs.readFile(path.join(target.userFiles, "Rules", "custom.md"), "utf8")).toBe("rule")
		expect(await fs.readFile(path.join(target.tasks, "task-1", "ui_messages.json"), "utf8")).toBe("messages")
		expect(await fs.readFile(path.join(target.extensionState, "taskHistory.json"), "utf8")).toBe("history")
		await expect(fs.access(source.userFiles)).rejects.toMatchObject({ code: "ENOENT" })
		await expect(fs.access(source.tasks)).rejects.toMatchObject({ code: "ENOENT" })
		await expect(fs.access(source.extensionState)).rejects.toMatchObject({ code: "ENOENT" })
	})

	it("does not overwrite conflicting destination files or remove source data", async () => {
		const { source, target } = await createLocations()
		const sourceFile = path.join(source.data, "globalState.json")
		const targetFile = path.join(target.data, "globalState.json")
		await fs.mkdir(path.dirname(sourceFile), { recursive: true })
		await fs.mkdir(path.dirname(targetFile), { recursive: true })
		await fs.writeFile(sourceFile, '{"value":"source"}')
		await fs.writeFile(targetFile, '{"value":"target"}')

		await expect(migrateUserDataLocations(source, target)).rejects.toThrow("Conflicting user data exists")
		expect(await fs.readFile(sourceFile, "utf8")).toBe('{"value":"source"}')
		expect(await fs.readFile(targetFile, "utf8")).toBe('{"value":"target"}')
	})

	it("rejects overlapping source and destination directories", async () => {
		const root = path.join(os.tmpdir(), `cline-overlap-${Date.now()}`)
		const source = getCustomUserDataLocations(root)
		const target = getCustomUserDataLocations(path.join(root, "data", "nested"))

		await expect(migrateUserDataLocations(source, target)).rejects.toThrow("overlapping user data paths")
	})

	it("blocks migration when the user files contain git worktrees", async () => {
		const { source } = await createLocations()
		const worktreeGitFile = path.join(source.userFiles, "Worktrees", "project", ".git")
		await fs.mkdir(path.dirname(worktreeGitFile), { recursive: true })
		await fs.writeFile(worktreeGitFile, "gitdir: ../../repo/.git/worktrees/project\n")

		await expect(assertUserDataMigrationIsSafe(source)).rejects.toThrow("git worktree")
	})

	it("blocks migrateUserDataLocations before copying worktrees", async () => {
		const { source, target } = await createLocations()
		const worktreeGitFile = path.join(source.userFiles, "Worktrees", "project", ".git")
		await fs.mkdir(path.dirname(worktreeGitFile), { recursive: true })
		await fs.writeFile(worktreeGitFile, "gitdir: ../../repo/.git/worktrees/project\n")

		await expect(migrateUserDataLocations(source, target)).rejects.toThrow("git worktree")
		await fs.access(worktreeGitFile)
	})

	it("allows migration when the Worktrees directory is empty", async () => {
		const { source } = await createLocations()
		await fs.mkdir(path.join(source.userFiles, "Worktrees"), { recursive: true })

		await assertUserDataMigrationIsSafe(source)
	})

	it("blocks migration when the current workspace is inside a source location", async () => {
		const { source } = await createLocations()
		const workspacePath = path.join(source.userFiles, "Worktrees", "project")

		await expect(assertUserDataMigrationIsSafe(source, [workspacePath])).rejects.toThrow("当前工作区")
	})

	it("allows migration when workspaces are outside the source locations", async () => {
		const { source } = await createLocations()
		const workspacePath = path.join(path.dirname(source.userFiles), "workspace")

		await assertUserDataMigrationIsSafe(source, [workspacePath])
	})

	it("recognizes a directory and its symlink as the same location", async () => {
		const { source } = await createLocations()
		await fs.mkdir(source.userFiles, { recursive: true })
		const alias = path.join(tempDir as string, "user-files-alias")
		await fs.symlink(source.userFiles, alias, process.platform === "win32" ? "junction" : "dir")

		expect(await pathsReferToSameDirectory(source.userFiles, alias)).toBe(true)
	})

	it("does not migrate a target that is a symlink to the source", async () => {
		const { source } = await createLocations()
		const ruleFile = path.join(source.userFiles, "Rules", "custom.md")
		await fs.mkdir(path.dirname(ruleFile), { recursive: true })
		await fs.writeFile(ruleFile, "rule")

		const targetRoot = path.join(tempDir as string, "target-root")
		const target = getCustomUserDataLocations(targetRoot)
		await fs.mkdir(path.dirname(target.userFiles), { recursive: true })
		await fs.symlink(source.userFiles, target.userFiles, process.platform === "win32" ? "junction" : "dir")

		const entries = await copyUserDataLocations(source, target)

		expect(entries.some((entry) => entry.sourcePath === source.userFiles)).toBe(false)
		await fs.access(ruleFile)
	})
})
