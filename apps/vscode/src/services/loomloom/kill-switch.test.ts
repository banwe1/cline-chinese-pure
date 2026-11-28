import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { type BatchSession, type SkillBot } from "@shared/loomloom"
import type { LoomLoomAvailability } from "./availability"
import { BatchService, type BatchStore } from "./batch-service"
import { LoomLoomClient } from "./client"
import { CreatorService } from "./creator-service"

const listing: SkillBot = {
	id: "listing",
	name: "测试扩写",
	description: "",
	versionId: "v1",
	availability: "available",
	fee: { amount: "0.10", currency: "CNY" },
	schema: {
		schema_version: "loom_market_public_input_schema_v1",
		fields: [{ key: "text", label: "原文", required: true, value_type: "string" }],
	},
}
const quote = {
	id: "quote-1",
	revision: 1,
	hash: "hash-1",
	versionId: "v1",
	inputRows: [],
	payable: { amount: "0.10", currency: "CNY" },
	taskCount: 1,
	at: 0,
	valid: true,
}
const services: Array<BatchService | CreatorService> = []
const directories: string[] = []
afterEach(() => {
	for (const service of services) if ("dispose" in service) service.dispose()
	services.length = 0
	for (const directory of directories.splice(0)) void rm(directory, { recursive: true, force: true })
})
const store = (): BatchStore => {
	const persisted: BatchSession[] = []
	return {
		loadAll: async () => persisted.map((session) => structuredClone(session)),
		save: async (session) => {
			const next = persisted.filter((p) => p.taskId !== session.taskId)
			next.push(structuredClone(session))
			persisted.length = 0
			persisted.push(...next)
		},
	}
}
const api = {
	detail: async () => structuredClone(listing),
	quote: async () => structuredClone(quote),
	execute: async () => {
		throw new Error("kill-switch 测试不发起付费运行。")
	},
	run: async () => ({ status: "running", total: 1, completed: 0, failed: 0, rows: [], artifacts: [] }),
}
/** An already submitted run stays visible while the switch is down. */
const runningSession = (): BatchSession => ({
	version: 1,
	id: "batch-1",
	taskId: "task",
	enabled: true,
	revision: 1,
	phase: "running",
	listing: structuredClone(listing),
	rows: [],
	results: [],
	artifacts: [],
	quote: structuredClone(quote),
	attempt: { requestId: "req-1", quote: structuredClone(quote), runId: "run-1" },
	events: [],
})

describe("Batch release switch (host authority)", () => {
	it("rejects new input work while off but keeps refreshing the submitted run", async () => {
		let state: LoomLoomAvailability = "on"
		const service = new BatchService(
			store(),
			api,
			() => {},
			60_000,
			() => state,
		)
		services.push(service)
		await service.setEnabled("task", true, path.resolve("test-workspace"))

		state = "off"
		await expect(service.setEnabled("task", true, path.resolve("test-workspace"))).rejects.toThrow("暂时关闭")
		await expect(service.command("task", { action: "quote", revision: 1 })).rejects.toThrow("暂时关闭")
		await expect(
			service.command("task", { action: "patch", revision: 1, rows: [{ id: "row", values: { text: "x" } }] }),
		).rejects.toThrow("暂时关闭")
		await expect(service.command("task", { action: "newBatch" })).rejects.toThrow("暂时关闭")
		await expect(service.writeWorksheet("task", 1, undefined, "C2", [["x"]])).rejects.toThrow("暂时关闭")
		// Leaving the surface always works; it must not be blocked by the switch.
		await service.setEnabled("task", false)
	})

	it("keeps history, results and run refresh readable while off", async () => {
		const saved = store()
		await saved.save(runningSession())
		const service = new BatchService(
			saved,
			api,
			() => {},
			60_000,
			() => "off",
		)
		services.push(service)

		const snapshot = await service.snapshot("task")
		expect(snapshot?.attempt?.runId).toBe("run-1")
		expect((await service.worksheetMetadata("task"))?.id).toBeDefined()
		const refreshed = await service.command("task", { action: "refreshRun" })
		expect(refreshed.attempt?.runId).toBe("run-1")
	})

	it("changes nothing when no switch is wired (default on)", async () => {
		const service = new BatchService(store(), api, () => {}, 60_000)
		services.push(service)
		await service.setEnabled("task", true, path.resolve("test-workspace"))
		// Whatever validation error quote produces, it must not be the switch.
		let message = ""
		try {
			await service.command("task", { action: "quote", revision: 0 })
		} catch (error) {
			message = error instanceof Error ? error.message : String(error)
		}
		expect(message).not.toBe("")
		expect(message).not.toContain("只读")
		expect(message).not.toContain("暂时关闭")
	})
})

describe("Creator release switch (host authority)", () => {
	async function creator(availability: () => LoomLoomAvailability) {
		const directory = await mkdtemp(path.join(os.tmpdir(), "loomloom-kill-switch-"))
		directories.push(directory)
		const calls: string[] = []
		const transport = (async (url: string | URL | Request) => {
			calls.push(new URL(String(url)).pathname)
			return new Response(JSON.stringify({ items: [] }), { headers: { "Content-Type": "application/json" } })
		}) as typeof fetch
		const service = new CreatorService(new LoomLoomClient(() => "test-credential", transport), directory, availability)
		services.push(service)
		return { service, calls }
	}

	it("rejects remote writes and paid test runs with zero HTTP calls", async () => {
		const { service, calls } = await creator(() => "off")
		await expect(
			service.execute({ action: "createTemplate", name: "工作流", description: "", confirm: true }),
		).rejects.toThrow("暂时关闭")
		await expect(service.execute({ action: "uploadPrivateInput", jsonl: "{}" })).rejects.toThrow("暂时关闭")
		expect(calls).toHaveLength(0)
	})

	it("still reads context and review status while off", async () => {
		const { service, calls } = await creator(() => "off")
		const context = await service.execute({ action: "context" })
		const reviews = await service.execute({ action: "reviews" })
		expect(context).toEqual({ items: [] })
		expect(reviews).toEqual({ items: [] })
		expect(calls).toHaveLength(2)
		expect(calls.every((route) => !route.includes("publish"))).toBe(true)
	})

	it("keeps the local draft editable while read-only", async () => {
		const { service } = await creator(() => "read-only")
		await expect(
			service.execute({ action: "createTemplate", name: "工作流", description: "", confirm: true }),
		).rejects.toThrow("只读模式")
		const saved = await service.execute(
			{ action: "saveDraft", draft: { name: "本地草稿", feeAmount: "2", validatedSpecJson: "", templateId: "private-1" } },
			"task-one",
		)
		expect(typeof saved.updatedAt).toBe("number")
	})
})
