import { describe, expect, test } from "bun:test";
import { checkAndDispatch } from "../scripts/cf-watcher/index.js";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function createMockFetch(options: { branchStatus?: number; upstreamTag?: string; localSnapshot?: string } = {}) {
	const calls: string[] = [];
	const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const method = init?.method ?? "GET";
		calls.push(`${method} ${url}`);
		if (url.includes("/actions/workflows/upstream-watch.yml/runs")) return jsonResponse({ workflow_runs: [] });
		if (url.endsWith("/releases/latest")) return jsonResponse({ tag_name: options.upstreamTag ?? "v19.8.16" });
		if (url.endsWith("/contents/scripts")) {
			return jsonResponse([{ name: `snapshot-${options.localSnapshot ?? "19.8.15"}.json` }]);
		}
		if (url.includes("/git/ref/heads/auto-sync/")) {
			const status = options.branchStatus ?? 404;
			return jsonResponse(status === 404 ? { message: "Not Found" } : { ref: "refs/heads/auto-sync/omp-19.8.16" }, status);
		}
		if (url.endsWith("/dispatches")) return new Response(null, { status: 204 });
		throw new Error(`unexpected fetch: ${method} ${url}`);
	};
	return { fetchImpl: fetchImpl as typeof fetch, calls };
}

describe("cf-watcher checkAndDispatch", () => {
	test("已有待复核分支时跳过 dispatch", async () => {
		const { fetchImpl, calls } = createMockFetch({ branchStatus: 200 });
		const result = await checkAndDispatch({ GH_TOKEN: "test-token" }, fetchImpl);
		expect(result).toEqual({
			status: "skipped_pending_review",
			localVer: "19.8.15",
			upstreamVer: "19.8.16",
			branch: "auto-sync/omp-19.8.16",
		});
		expect(calls.some(call => call === "GET https://api.github.com/repos/xiyingruyi/omp-zh/git/ref/heads/auto-sync/omp-19.8.16")).toBe(true);
		expect(calls.some(call => call.endsWith("/dispatches"))).toBe(false);
	});

	test("待复核分支不存在（404）时正常触发 dispatch", async () => {
		const { fetchImpl, calls } = createMockFetch({ branchStatus: 404 });
		const result = await checkAndDispatch({ GH_TOKEN: "test-token" }, fetchImpl);
		expect(result).toEqual({ status: "dispatched", localVer: "19.8.15", upstreamVer: "19.8.16" });
		const branchIndex = calls.findIndex(call => call.includes("/git/ref/heads/auto-sync/"));
		const dispatchIndex = calls.findIndex(call => call.endsWith("/dispatches"));
		expect(branchIndex).toBeGreaterThanOrEqual(0);
		expect(dispatchIndex).toBeGreaterThan(branchIndex);
	});

	test("本地已对齐上游时不查分支也不触发 dispatch", async () => {
		const { fetchImpl, calls } = createMockFetch({ upstreamTag: "v19.8.15", localSnapshot: "19.8.15" });
		const result = await checkAndDispatch({ GH_TOKEN: "test-token" }, fetchImpl);
		expect(result).toEqual({ status: "up_to_date", localVer: "19.8.15", upstreamVer: "19.8.15" });
		expect(calls.some(call => call.includes("/git/ref/heads/"))).toBe(false);
		expect(calls.some(call => call.endsWith("/dispatches"))).toBe(false);
	});

	test("分支检查返回其他状态时告警并保守继续 dispatch", async () => {
		const { fetchImpl, calls } = createMockFetch({ branchStatus: 500 });
		const result = await checkAndDispatch({ GH_TOKEN: "test-token" }, fetchImpl);
		expect(result).toEqual({ status: "dispatched", localVer: "19.8.15", upstreamVer: "19.8.16" });
		expect(calls.some(call => call.endsWith("/dispatches"))).toBe(true);
	});
});
