# omp-zh

> 个人自用项目，由 AI Agent 制作与维护，按个人使用节奏随 `omp` 版本更新。

[oh-my-pi](https://github.com/can1357/oh-my-pi)（`omp`）**19.8.15** 的简体中文汉化插件，Fork 自 [Krimoire/omp-zh](https://github.com/Krimoire/omp-zh)。仅翻译界面文案，不改官方二进制、配置键名、命令名或模型输出，运行时零网络请求。

## 安装与更新

需要 `omp >= 19.8.9`：

```bash
# 添加插件目录（一次性）
omp plugin marketplace add xiyingruyi/omp-zh

# 安装
omp plugin install omp-zh@xiyingruyi

# 更新（也可在 TUI 的 /marketplace 里点击升级，或开启 marketplace.autoUpdate）
omp plugin upgrade omp-zh@xiyingruyi

# 卸载
omp plugin uninstall omp-zh@xiyingruyi
```

插件目录定义在仓库的 `.omp-plugin/marketplace.json`；版本号取自 `package.json`，自动同步工作流会在每次提交时递增 patch 版本，供 marketplace 的 semver 升级检测识别。

安装或更新后重开 `omp` 标签页即可生效。环境变量 `OMP_ZH=0/1` 可临时开关；状态保存在 `~/.omp/agent/omp-zh.json`（不改动 `config.yml`）。

## 命令

| 命令 | 作用 |
|---|---|
| `/zh-cn` / `status` | 查看状态与词表条数 |
| `/zh-cn on` / `off` / `toggle` | 热切换中英文（无需重启） |
| `/zh-cn scope all\|settings\|commands\|chrome` | 限定汉化范围 |
| `/zh-cn reload` | 重载 `catalog/` 词表 |
| `/zh-cn doctor` | 自检覆盖率与版本差异 |
| `/zh-cn capture on\|off` | 收集未命中词表的界面文案 |

## 覆盖范围（omp 19.8.15）

| 类别 | 覆盖率 |
|---|---|
| 设置项（名称 + 说明） | 549 / 549（100%） |
| 选项标签 | 572 / 572（100%） |
| 选项说明 | 597 / 597（100%） |
| 设置分组 | 64 / 64（100%） |
| 命令与子命令 | 265 / 265（100%） |
| 界面文案 & `/wrapped` | 248 / 248（100%） |

不译命令名、配置键、枚举值与专名（`scripts/proper-nouns.json`）；宿主未导出的设置页顶栏标签页与内部 dialog 暂不支持。

## 自动同步

Cloudflare Worker 每 15 分钟巡检上游新版本，发现更新后触发 GitHub Actions 由 Cloudflare Workers AI `@cf/qwen/qwen3.8-27b` 自动增量翻译并校验发布。

## License

[MIT](LICENSE)
