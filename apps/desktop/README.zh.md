# `@deepseek-ai/dsh-desktop`

[English](README.md) | 中文

DeepSeek Harness 的 macOS 桌面客户端：一个 Electron 外壳，负责管理本地 `dsh web` 宿主子进程，并在 `BrowserWindow` 中展示该宿主的环回 Web 界面。

外壳并不重新实现 agent。它只做三件事：打包一个可运行的运行时闭包（匹配架构的 Node 二进制 + 构建后的 `dsh` CLI + Web 前端），在环回端口上启动 `dsh web`，并加载该 URL。窗口加载的是宿主自身的 URL——绝不直接加载前端 `dist`——因为只有 `dsh web` 会注入 `window.__DSH_BOOT__`，而那是 Web 外壳所需的启动清单。

## 目录结构

```
src/main.ts                 Electron 主进程：窗口、单实例锁、宿主生命周期
src/host.ts                 WebHost：用打包的 Node 运行打包的 dsh CLI，
                            把 `dsh web: http://…` 行当作就绪信号，退出时回收子进程
scripts/sync-runtime-manifest.mjs   重新生成 runtime/package.json（部署根清单）
scripts/stage-runtime.mjs           物化 runtime/staged/app/（Node 二进制 + 部署闭包）
scripts/gen-icon.sh                 由 Web 外壳 favicon 渲染 build/icon.icns
runtime/package.json         仅依赖的部署根；其闭包就是打包进应用的运行时
runtime/staged/app/          构建产物（gitignore）：node/bin/node + node_modules/…
electron-builder.yml         DMG + ZIP 目标、hardened runtime、entitlements、公证
```

子进程从真实目录运行（`extraResources`，绝不放进 `app.asar`），因为它需要读取并执行普通文件和原生插件。

## 要求

- macOS（宿主架构）；Node ≥ 22.19、`pnpm`，以及已构建的仓库产物（在仓库根执行 `pnpm run build`）。
- `electron` 与 `electron-builder` 是根 `pnpm install` 安装的开发依赖。

## 脚本

在本目录执行（`pnpm --filter @deepseek-ai/dsh-desktop run <script>`）：

| 脚本 | 用途 |
|---|---|
| `build` | 用 `tsc` 把主进程编译到 `lib/`。 |
| `sync-runtime-manifest` | 按当前 workspace 闭包重新生成 `runtime/package.json`。 |
| `stage` | 把运行时闭包构建到 `runtime/staged/app/`（部署 + 打包 Node）。 |
| `gen-icon` | 由 Web 外壳 favicon 渲染 `build/icon.icns`。 |
| `start` | `build` + `stage`，然后用本地 `electron` 运行应用。 |
| `dist` | `build` + `stage`，把 `dmg` 与 `zip` 打包到 `dist/`。 |
| `dist:dir` | 同上，但只产出未打包的 `.app`（`electron-builder --dir`）。 |

`stage` 会下载与宿主架构匹配的固定版本 Node 二进制，因此产出的应用只在执行 stage 的那台机器上可运行。跨架构构建（Intel 与 Apple silicon）必须在对应架构上分别执行 `stage`。

## 签名与公证

签名与公证由环境驱动，因此没有 Apple 凭据的开发者仍能产出一个可运行的（未签名）DMG：

- **签名** — 钥匙串里的 `Developer ID Application` 证书，或 `CSC_LINK` / `CSC_KEY_PASSWORD`。
- **公证** — `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。

## 已知限制与待办

- 子宿主只绑定 `127.0.0.1`；桌面界面不涉及局域网访问。
- 应用一次只针对一种宿主架构构建；暂不产出 universal 包。
- 尚无菜单栏、托盘或自动更新；窗口是唯一的界面外壳。
