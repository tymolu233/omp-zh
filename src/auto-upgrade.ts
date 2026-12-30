/**
 * 宿主版本领先于随包快照时的后台静默自更新。
 *
 * 触发条件：
 *  - `hostVersion > bundledVersion`（例如用户刚升级 `omp` 到新版本，而本机 marketplace 插件还停在旧版）；
 *  - 未设置 `OMP_ZH_NO_AUTO_UPGRADE=1` 且不在单元测试环境；
 *  - 距离上次为同一宿主版本触发已超过冷却时间（默认 15 分钟）。
 *
 * 行为：以 detached + stdio:"ignore" 后台静默拉取 marketplace 并升级 `omp-zh@xiyingruyi`，
 * 不阻塞会话启动、不在首屏刷红叉，下次打开 `omp` 标签页即自动加载新版本。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SNAPSHOT_FILE } from "./i18n/catalog";

const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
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
	now?: number;
	execPath?: string;
	env?: Record<string, string | undefined>;
	logger?: AutoUpgradeLogger;
	spawnUpgrade?: (ompCmd: string) => void;
}

interface CooldownState {
	hostVersion?: string;
	bundledVersion?: string;
	triggeredAt?: number;
}

function parseSemverTuple(version: string | undefined): [number, number, number] | undefined {
	if (!version) return undefined;
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** 从随包快照路径（如 `.../snapshot-19.8.16.json`）提取版本号。 */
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

function readCooldownState(path: string): CooldownState | undefined {
	if (!existsSync(path)) return undefined;
	try {
		return JSON.parse(readFileSync(path, "utf8")) as CooldownState;
	} catch {
		return undefined;
	}
}

function writeCooldownState(path: string, state: CooldownState): void {
	try {
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, `${JSON.stringify(state, null, "\t")}\n`, "utf8");
	} catch {
		// 冷却文件写失败时不影响主流程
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
 * 若宿主版本高于随包快照且不在冷却期内，则在后台静默拉取并升级本机插件。
 * 返回是否实际触发了后台升级。
 */
export function maybeTriggerBackgroundUpgrade(options: AutoUpgradeOptions): boolean {
	const env = options.env ?? process.env;
	if (env.OMP_ZH_NO_AUTO_UPGRADE === "1" || env.NODE_ENV === "test") return false;
	const bundledVersion = options.bundledVersion ?? bundledSnapshotVersion();
	if (!isHostAheadOfBundled(options.hostVersion, bundledVersion)) return false;

	const now = options.now ?? Date.now();
	const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
	const statePath = options.agentDir ? join(options.agentDir, "omp-zh-autoupgrade.json") : undefined;
	if (statePath) {
		const prev = readCooldownState(statePath);
		if (
			prev &&
			prev.hostVersion === options.hostVersion &&
			typeof prev.triggeredAt === "number" &&
			now - prev.triggeredAt < cooldownMs
		) {
			return false;
		}
		writeCooldownState(statePath, {
			hostVersion: options.hostVersion,
			bundledVersion,
			triggeredAt: now,
		});
	}

	const ompCmd = resolveOmpExecutable(options.execPath);
	try {
		(options.spawnUpgrade ?? spawnDetachedUpgrade)(ompCmd);
		options.logger?.info?.(
			`[omp-zh] host ${options.hostVersion} > bundled ${bundledVersion}, triggered silent background upgrade via ${ompCmd}`,
		);
		return true;
	} catch {
		return false;
	}
}
