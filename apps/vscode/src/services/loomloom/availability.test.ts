import { describe, expect, it } from "bun:test"
import { availabilityFrom } from "./availability"

describe("LoomLoom availability", () => {
	it("stays on unless something explicitly narrows it", () => {
		expect(availabilityFrom(undefined)).toBe("on")
		expect(availabilityFrom(true)).toBe("on")
		expect(availabilityFrom({ unexpected: "shape" })).toBe("on")
		expect(availabilityFrom("", "")).toBe("on")
		expect(availabilityFrom(true, "not-a-state")).toBe("on")
	})

	it("turns off only on an explicit false", () => {
		expect(availabilityFrom(false)).toBe("off")
		expect(availabilityFrom(true, "0")).toBe("off")
		expect(availabilityFrom(true, "off")).toBe("off")
		expect(availabilityFrom(false, "1")).toBe("on")
	})

	it("narrows to read-only from the flag payload or an override", () => {
		expect(availabilityFrom(true, "readonly")).toBe("read-only")
		expect(availabilityFrom(true, "read-only")).toBe("read-only")
		expect(availabilityFrom("read-only")).toBe("read-only")
		expect(availabilityFrom({ mode: "read-only" })).toBe("read-only")
		expect(availabilityFrom("read-only", "1")).toBe("on")
	})

	it("ignores surrounding whitespace in overrides", () => {
		expect(availabilityFrom(true, " 0 ")).toBe("off")
		expect(availabilityFrom(true, " READONLY ")).toBe("read-only")
	})
})
