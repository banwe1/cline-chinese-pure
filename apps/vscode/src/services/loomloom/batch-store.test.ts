import { afterEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { BatchSession } from "@shared/loomloom"
import { BatchService, type BatchStore, FileBatchStore } from "./batch-service"
import type { BatchApi } from "./client"

const directories: string[] = []
const services: BatchService[] = []
afterEach(async () => {
	for (const service of services) service.dispose()
	services.length = 0
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})
async function tempDirectory() {
	const directory = await mkdtemp(path.join(os.tmpdir(), "cline-batch-store-"))
	directories.push(directory)
	return directory
}
/** The store keys session files by a hash, so tests must use the same key. */
const sessionKey = (taskId: string) => createHash("sha256").update(JSON.stringify(taskId)).digest("hex")
function sessionOf(taskId: string): BatchSession {
	return {
		version: 1,
		id: `batch-${taskId}`,
		taskId,
		enabled: true,
		revision: 0,
		phase: "collecting",
		rows: [],
		results: [],
		artifacts: [],
		events: [],
	}
}
function track(service: BatchService) {
	services.push(service)
	return service
}
const api: BatchApi = {
	detail: async () => {
		throw new Error("本地恢复测试不访问市场。")
	},
	quote: async () => {
		throw new Error("本地恢复测试不报价。")
	},
	execute: async () => {
		throw new Error("本地恢复测试不发起付费运行。")
	},
	run: async () => {
		throw new Error("本地恢复测试不查询运行。")
	},
}

describe("Batch local session restore", () => {
	it("keeps every other task when one session file is unreadable", async () => {
		const directory = await tempDirectory()
		const store = new FileBatchStore(directory)
		await store.save(sessionOf("task-a"))
		await store.save(sessionOf("task-b"))
		const corrupt = path.join(directory, `${sessionKey("task-c")}.json`)
		await writeFile(corrupt, "{ 这不是 JSON", "utf8")

		const loaded = new FileBatchStore(directory)
		const service = track(new BatchService(loaded, api, () => {}, 60_000))
		await service.ready

		expect(loaded.problems()).toHaveLength(1)
		expect(loaded.problems()[0].key).toBe(sessionKey("task-c"))
		// The unreadable file is preserved byte for byte instead of being deleted.
		const [quarantined] = await readdir(path.join(directory, "quarantine"))
		expect(quarantined.startsWith(sessionKey("task-c"))).toBe(true)
		expect(await readFile(path.join(directory, "quarantine", quarantined), "utf8")).toBe("{ 这不是 JSON")
		// The remaining tasks keep their input table and quote state.
		expect((await service.snapshot("task-a"))?.taskId).toBe("task-a")
		expect((await service.snapshot("task-b"))?.taskId).toBe("task-b")
		expect(service.storageProblems()).toHaveLength(1)
		// Moving the file aside means the next start does not fail on it again.
		await expect(readFile(corrupt, "utf8")).rejects.toThrow()
		await loaded.loadAll()
		expect(loaded.problems()).toHaveLength(0)
	})

	it("quarantines a session file it cannot parse and reports the reason without its content", async () => {
		const directory = await tempDirectory()
		const store = new FileBatchStore(directory)
		await store.save(sessionOf("task-a"))
		const incompatible = path.join(directory, `${sessionKey("task-b")}.json`)
		await writeFile(incompatible, JSON.stringify({ ...sessionOf("task-b"), version: 2 }), "utf8")

		const loaded = new FileBatchStore(directory)
		const service = track(new BatchService(loaded, api, () => {}, 60_000))
		await service.ready

		const [problem] = service.storageProblems()
		expect(problem.message).toContain("格式不兼容")
		// The reason must never echo file content or paths: it is safe to log.
		expect(problem.message).not.toContain(directory)
		expect(problem.quarantinedAs).toContain(path.join(directory, "quarantine"))
		expect((await service.snapshot("task-a"))?.taskId).toBe("task-a")
		expect(await service.snapshot("task-b")).toBeUndefined()
	})

	it("does not move a file it merely failed to read", async () => {
		const directory = await tempDirectory()
		const key = sessionKey("task-d")
		await mkdir(path.join(directory, `${key}.json`))
		const store = new FileBatchStore(directory)

		expect(await store.loadAll()).toHaveLength(0)
		const [problem] = store.problems()
		expect(problem.quarantinedAs).toBeUndefined()
		expect(problem.message).toContain("已跳过")
		// A transient/permission failure must leave the user's file where it is.
		expect((await stat(path.join(directory, `${key}.json`))).isDirectory()).toBe(true)
	})

	it("does not deny every task when the whole restore fails", async () => {
		const broken: BatchStore = {
			loadAll: async () => {
				throw Object.assign(new Error("无法列举目录"), { code: "EACCES" })
			},
			save: async () => {},
		}
		const service = track(new BatchService(broken, api, () => {}, 60_000))

		// Before this guard, `ready` rejected and every snapshot threw.
		await service.ready
		expect(await service.snapshot("task")).toBeUndefined()
		expect(await service.snapshot(undefined)).toBeUndefined()
		expect(service.storageProblems()).toHaveLength(1)
		expect(service.storageProblems()[0].message).toContain("EACCES")
	})
})
