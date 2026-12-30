import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bundledSnapshotVersion,
	DEFAULT_LAG_REMIND_MS,
	handleVersionLag,
	hasNativeMarketplaceAutoUpdate,
	isHostAheadOfBundled,
	resolveOmpExecutable,
} from "../src/auto-upgrade";

describe("版本滞后追踪与后台静默自更新", () => {
	test("版本比较、快照提取与原生 autoUpdate 配置识别准确", () => {
		expect(bundledSnapshotVersion("/tmp/omp-zh/scripts/snapshot-19.9.0.json")).toBe("19.9.0");
		expect(isHostAheadOfBundled("19.9.1", "19.9.0")).toBe(true);
		expect(isHostAheadOfBundled("19.9.0", "19.9.0")).toBe(false);
		expect(isHostAheadOfBundled("19.8.16", "19.9.0")).toBe(false);
		expect(isHostAheadOfBundled(undefined, "19.9.0")).toBe(false);
		expect(resolveOmpExecutable("/Users/me/.local/bin/omp")).toBe("/Users/me/.local/bin/omp");
		expect(resolveOmpExecutable("/Users/me/.bun/bin/bun")).toBe("omp");

		const dirAuto = mkdtempSync(join(tmpdir(), "omp-zh-cfg-auto-"));
		writeFileSync(join(dirAuto, "config.yml"), "browser:\n  enabled: true\nmarketplace:\n  autoUpdate: auto\n");
		expect(hasNativeMarketplaceAutoUpdate(dirAuto)).toBe(true);

		const dirNotify = mkdtempSync(join(tmpdir(), "omp-zh-cfg-notify-"));
		writeFileSync(join(dirNotify, "config.yml"), "marketplace:\n  autoUpdate: notify\n");
		expect(hasNativeMarketplaceAutoUpdate(dirNotify)).toBe(false);
	});

	test("原生已开 marketplace.autoUpdate: auto 时不重复 spawn，仅在滞后超 24 小时后提醒，对齐后清理状态", () => {
		const dir = mkdtempSync(join(tmpdir(), "omp-zh-lag-native-"));
		writeFileSync(join(dir, "config.yml"), "marketplace:\n  autoUpdate: auto\n");
		const calls: string[] = [];
		const t0 = 1_700_000_000_000;

		const first = handleVersionLag({
			hostVersion: "19.9.1",
			bundledVersion: "19.9.0",
			agentDir: dir,
			env: {},
			now: t0,
			spawnUpgrade: cmd => calls.push(cmd),
		});
		expect(first).toEqual({
			hostAhead: true,
			laggingOverThreshold: false,
			lagHours: 0,
			triggeredUpgrade: false,
			nativeAutoUpdate: true,
		});
		expect(calls).toHaveLength(0);

		// 23 小时内仍静默
		const at23h = handleVersionLag({
			hostVersion: "19.9.1",
			bundledVersion: "19.9.0",
			agentDir: dir,
			env: {},
			now: t0 + 23 * 60 * 60 * 1000,
			spawnUpgrade: cmd => calls.push(cmd),
		});
		expect(at23h.laggingOverThreshold).toBe(false);
		expect(at23h.lagHours).toBe(23);

		// 满 24 小时触发温和提示
		const at25h = handleVersionLag({
			hostVersion: "19.9.1",
			bundledVersion: "19.9.0",
			agentDir: dir,
			env: {},
			now: t0 + DEFAULT_LAG_REMIND_MS + 60 * 60 * 1000,
			spawnUpgrade: cmd => calls.push(cmd),
		});
		expect(at25h.laggingOverThreshold).toBe(true);
		expect(at25h.lagHours).toBe(25);
		expect(calls).toHaveLength(0);

		// 版本对齐后自动清理状态文件
		const aligned = handleVersionLag({
			hostVersion: "19.9.1",
			bundledVersion: "19.9.1",
			agentDir: dir,
			env: {},
			now: t0 + 26 * 60 * 60 * 1000,
			spawnUpgrade: cmd => calls.push(cmd),
		});
		expect(aligned.hostAhead).toBe(false);
		expect(existsSync(join(dir, "omp-zh-autoupgrade.json"))).toBe(false);
	});

	test("未开原生 autoUpdate 时按冷却期兜底触发后台升级，可通过环境变量关闭", () => {
		const dir = mkdtempSync(join(tmpdir(), "omp-zh-lag-fallback-"));
		const calls: string[] = [];

		expect(
			handleVersionLag({
				hostVersion: "19.9.1",
				bundledVersion: "19.9.0",
				agentDir: dir,
				env: { OMP_ZH_NO_AUTO_UPGRADE: "1" },
				now: 1_000_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}).triggeredUpgrade,
		).toBe(false);

		expect(
			handleVersionLag({
				hostVersion: "19.9.1",
				bundledVersion: "19.9.0",
				agentDir: dir,
				env: {},
				now: 1_000_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}).triggeredUpgrade,
		).toBe(true);
		expect(calls).toEqual(["/usr/local/bin/omp"]);

		// 冷却期内不重复触发
		expect(
			handleVersionLag({
				hostVersion: "19.9.1",
				bundledVersion: "19.9.0",
				agentDir: dir,
				env: {},
				now: 1_000_000 + 60_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}).triggeredUpgrade,
		).toBe(false);
		expect(calls).toHaveLength(1);

		// 超过冷却期允许再次尝试
		expect(
			handleVersionLag({
				hostVersion: "19.9.1",
				bundledVersion: "19.9.0",
				agentDir: dir,
				env: {},
				now: 1_000_000 + 20 * 60_000,
				execPath: "/usr/local/bin/omp",
				spawnUpgrade: cmd => calls.push(cmd),
			}).triggeredUpgrade,
		).toBe(true);
		expect(calls).toHaveLength(2);
	});
});
