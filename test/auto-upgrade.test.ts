import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bundledSnapshotVersion,
	isHostAheadOfBundled,
	maybeTriggerBackgroundUpgrade,
	resolveOmpExecutable,
} from "../src/auto-upgrade";

describe("后台静默自更新", () => {
	test("版本比较与快照版本提取准确", () => {
		expect(bundledSnapshotVersion("/tmp/omp-zh/scripts/snapshot-19.8.16.json")).toBe("19.8.16");
		expect(isHostAheadOfBundled("19.9.0", "19.8.16")).toBe(true);
		expect(isHostAheadOfBundled("19.8.16", "19.8.16")).toBe(false);
		expect(isHostAheadOfBundled("19.8.15", "19.8.16")).toBe(false);
		expect(isHostAheadOfBundled(undefined, "19.8.16")).toBe(false);
		expect(resolveOmpExecutable("/Users/me/.local/bin/omp")).toBe("/Users/me/.local/bin/omp");
		expect(resolveOmpExecutable("/Users/me/.bun/bin/bun")).toBe("omp");
	});

	test("宿主领先时仅在冷却期外触发一次，可通过环境变量关闭", () => {
		const dir = mkdtempSync(join(tmpdir(), "omp-zh-autoupgrade-"));
		const calls: string[] = [];

		// 版本一致不触发
		expect(
			maybeTriggerBackgroundUpgrade({
				hostVersion: "19.8.16",
				bundledVersion: "19.8.16",
				agentDir: dir,
				env: {},
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}),
		).toBe(false);

		// 显式关闭不触发
		expect(
			maybeTriggerBackgroundUpgrade({
				hostVersion: "19.9.0",
				bundledVersion: "19.8.16",
				agentDir: dir,
				env: { OMP_ZH_NO_AUTO_UPGRADE: "1" },
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}),
		).toBe(false);

		// 首次检测到新版本触发后台升级
		expect(
			maybeTriggerBackgroundUpgrade({
				hostVersion: "19.9.0",
				bundledVersion: "19.8.16",
				agentDir: dir,
				env: {},
				now: 1_000_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}),
		).toBe(true);
		expect(calls).toEqual(["/usr/local/bin/omp"]);

		// 冷却期内重复打开不重复触发
		expect(
			maybeTriggerBackgroundUpgrade({
				hostVersion: "19.9.0",
				bundledVersion: "19.8.16",
				agentDir: dir,
				env: {},
				now: 1_000_000 + 60_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}),
		).toBe(false);
		expect(calls).toHaveLength(1);

		// 超过冷却期后允许再次尝试
		expect(
			maybeTriggerBackgroundUpgrade({
				hostVersion: "19.9.0",
				bundledVersion: "19.8.16",
				agentDir: dir,
				env: {},
				now: 1_000_000 + 20 * 60_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}),
		).toBe(true);
		expect(calls).toHaveLength(2);
	});
});
