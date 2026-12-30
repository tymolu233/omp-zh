/**
 * 宿主版本领先于随包快照时的滞后追踪与兜底静默自更新。
 *
 * 行为：
 *  1. 首次检测到 `hostVersion > bundledVersion` 时在 `<agentDir>/omp-zh-autoupgrade.json` 记录 `firstSeenAt`；
 *     连续滞后达到 24 小时仍未对齐时，返回 `laggingOver24h: true` 供首屏给出一行温和提示（0–24h 内保持静默无感）。
 *  2. 若 `<agentDir>/config.yml` 未开启宿主原生的 `marketplace.autoUpdate: auto`，则在冷却期（默认 15 分钟）外
 *     以 detached + stdio:"ignore" 后台静默执行 `omp plugin marketplace update` + `upgrade` 兜底；
 *     若宿主已开启原生 `auto`，直接让路以避免并发读写插件缓存。
 *  3. 宿主与随包快照重新对齐后自动清理旧滞后记录。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SNAPSHOT_FILE } from "./i18n/catalog";

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
export const DEFAULT_LAG_REMIND_MS = 24 * 60 * 60 * 1000;
const MARKETPLACE_NAME = "xiyingruyi";
const PLUGIN_SPEC = "omp-zh@xiyingruyi";

export interface AutoUpgradeLogger {
	info?: (message: string, ...args: unknown[]) => unknown;
}

export interface AutoUpgradeOptions {
	hostVersion?: string;
	bundledVersion?: string;
	agentDir?: string;
	cooldownMs?: number;
	remindAfterMs?: number;
	now?: number;
	execPath?: string;
	env?: Record<string, string | undefined>;
	logger?: AutoUpgradeLogger;
	spawnUpgrade?: (ompCmd: string) => void;
}

export interface VersionLagResult {
	hostAhead: boolean;
	laggingOverThreshold: boolean;
	lagHours: number;
	triggeredUpgrade: boolean;
	nativeAutoUpdate: boolean;
}

interface LagState {
	hostVersion?: string;
	bundledVersion?: string;
	firstSeenAt?: number;
	triggeredAt?: number;
}

function parseSemverTuple(version: string | undefined): [number, number, number] | undefined {
	if (!version) return undefined;
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** 从随包快照路径（如 `.../snapshot-19.9.0.json`）提取版本号。 */
export function bundledSnapshotVersion(snapshotFile: string = SNAPSHOT_FILE): string | undefined {
	const match = /snapshot-(\d+\.\d+\.\d+)\.json$/.exec(basename(snapshotFile));
	return match?.[1];
}

/** 判断宿主版本是否严格高于随包快照版本。 */
export function isHostAheadOfBundled(hostVersion: string | undefined, bundledVersion: string | undefined): boolean {
	const host = parseSemverTuple(hostVersion);
	const bundled = parseSemverTuple(bundledVersion);
	if (!host || !bundled) return false;
	for (let i = 0; i < 3; i++) {
		if (host[i] !== bundled[i]) return host[i] > bundled[i];
	}
	return false;
}

/** 解析本机 `omp` 可执行路径（若当前进程本身就是 `omp` 二进制则直接复用，否则回退 `PATH` 中的 `omp`）。 */
export function resolveOmpExecutable(execPath: string = process.execPath): string {
	return basename(execPath) === "omp" ? execPath : "omp";
}

/** 检查 `<agentDir>/config.yml` 是否已开启宿主原生的 `marketplace.autoUpdate: auto`。 */
export function hasNativeMarketplaceAutoUpdate(agentDir: string | undefined): boolean {
	if (!agentDir) return false;
	const cfgPath = join(agentDir, "config.yml");
	if (!existsSync(cfgPath)) return false;
	try {
		const lines = readFileSync(cfgPath, "utf8").split(/\r?\n/);
		let inMarketplace = false;
		for (const rawLine of lines) {
			const line = rawLine.replace(/#.*$/, "");
			if (!line.trim()) continue;
			if (/^marketplace\s*:\s*$/.test(line)) {
				inMarketplace = true;
				continue;
			}
			if (inMarketplace) {
				if (!/^\s+/.test(line)) {
					inMarketplace = false;
					continue;
				}
				const match = /^\s+autoUpdate\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/.exec(line);
				if (match) return match[1].toLowerCase() === "auto";
			}
		}
		return false;
	} catch {
		return false;
	}
}

function readLagState(path: string): LagState | undefined {
	if (!existsSync(path)) return undefined;
	try {
		return JSON.parse(readFileSync(path, "utf8")) as LagState;
	} catch {
		return undefined;
	}
}

function writeLagState(path: string, state: LagState): void {
	try {
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, `${JSON.stringify(state, null, "\t")}\n`, "utf8");
	} catch {
		// 状态文件写失败时不影响主流程
	}
}

function clearLagState(path: string): void {
	if (!existsSync(path)) return;
	try {
		unlinkSync(path);
	} catch {
		// 忽略清理失败
	}
}

function spawnDetachedUpgrade(ompCmd: string): void {
	const script = `"$1" plugin marketplace update ${MARKETPLACE_NAME} >/dev/null 2>&1 && "$1" plugin upgrade ${PLUGIN_SPEC} >/dev/null 2>&1`;
	const child = spawn("sh", ["-c", script, "_", ompCmd], {
		detached: true,
		stdio: "ignore",
		env: process.env,
	});
	child.unref();
}

/**
 * 追踪版本滞后时长，并在宿主未开启原生 `marketplace.autoUpdate: auto` 时按冷却期触发后台兜底升级。
 */
export function handleVersionLag(options: AutoUpgradeOptions): VersionLagResult {
	const bundledVersion = options.bundledVersion ?? bundledSnapshotVersion();
	const hostAhead = isHostAheadOfBundled(options.hostVersion, bundledVersion);
	const statePath = options.agentDir ? join(options.agentDir, "omp-zh-autoupgrade.json") : undefined;

	if (!hostAhead) {
		if (statePath) clearLagState(statePath);
		return {
			hostAhead: false,
			laggingOverThreshold: false,
			lagHours: 0,
			triggeredUpgrade: false,
			nativeAutoUpdate: false,
		};
	}

	const now = options.now ?? Date.now();
	const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
	const remindAfterMs = options.remindAfterMs ?? DEFAULT_LAG_REMIND_MS;
	const prev = statePath ? readLagState(statePath) : undefined;
	const samePair = prev?.hostVersion === options.hostVersion && prev?.bundledVersion === bundledVersion;
	const firstSeenAt = samePair && typeof prev?.firstSeenAt === "number" ? prev.firstSeenAt : now;
	const elapsedMs = Math.max(0, now - firstSeenAt);
	const laggingOverThreshold = elapsedMs >= remindAfterMs;
	const lagHours = Math.floor(elapsedMs / (60 * 60 * 1000));

	const env = options.env ?? process.env;
	const nativeAutoUpdate = hasNativeMarketplaceAutoUpdate(options.agentDir);
	const disabled = env.OMP_ZH_NO_AUTO_UPGRADE === "1" || env.NODE_ENV === "test";
	const inCooldown =
		samePair && typeof prev?.triggeredAt === "number" && now - prev.triggeredAt < cooldownMs;

	let triggeredUpgrade = false;
	let triggeredAt = samePair ? prev?.triggeredAt : undefined;

	if (!disabled && !nativeAutoUpdate && !inCooldown) {
		const ompCmd = resolveOmpExecutable(options.execPath);
		try {
			(options.spawnUpgrade ?? spawnDetachedUpgrade)(ompCmd);
			triggeredUpgrade = true;
			triggeredAt = now;
			options.logger?.info?.(
				`[omp-zh] host ${options.hostVersion} > bundled ${bundledVersion}, triggered silent background upgrade via ${ompCmd}`,
			);
		} catch {
			triggeredUpgrade = false;
		}
	}

	if (statePath) {
		writeLagState(statePath, {
			hostVersion: options.hostVersion,
			bundledVersion,
			firstSeenAt,
			...(triggeredAt !== undefined ? { triggeredAt } : {}),
		});
	}

	return {
		hostAhead: true,
		laggingOverThreshold,
		lagHours,
		triggeredUpgrade,
		nativeAutoUpdate,
	};
}
