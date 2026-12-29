# TranslateDoc Windows 离线开发包使用说明

适用：无外网的 Windows x64 开发机（已装 Node ≥ 20 与 pnpm 12.x）。
包内容（假设解压到 `D:\tdkit`）：

```
D:\tdkit\
├── repo-git.bundle            # 完整 git 仓库 bundle（含分支 desktop-batch-on，可 git clone）
├── pnpm-store\                # pnpm 内容寻址缓存（已含 win32+linux 双平台二进制）
├── npm-cache\                 # client/shell 的 npm 缓存（npm ci --offline 用）
├── electron-cache\            # Electron win32-x64 运行时 zip（含 SHASUMS256.txt）
├── output-prebuilt\chrome-mv3 # 预构建扩展产物（可直接先跑起来）
└── WINDOWS-OFFLINE-SETUP.md   # 本文件
```

## 一、首次配置（管理员或普通 cmd 均可）

```bat
:: 1) 从 bundle 克隆仓库（离线可用，等价于 clone）
cd /d D:\tdkit
git clone repo-git.bundle repo
cd repo

:: 2) 扩展本体依赖：从离线 store 安装（--offline 禁止任何网络访问）
pnpm install --offline --store-dir D:\tdkit\pnpm-store

:: 3) 构建扩展（产物 .output\chrome-mv3，包内已预置一份，可跳过先看效果）
pnpm build
```

## 二、桌面壳（Electron）运行调试

```bat
cd /d D:\tdkit\repo\client\shell

:: 1) 安装壳依赖（npm 离线缓存）
set npm_config_cache=D:\tdkit\npm-cache
npm ci --offline

:: 2) 让 Electron 从本地缓存解出 win32-x64 运行时（不联网）
set ELECTRON_CACHE=D:\tdkit\electron-cache
node node_modules\electron\install.js

:: 3) 启动（需先有 .output\chrome-mv3 构建产物）
set ELECTRON_DISABLE_SANDBOX=1
node_modules\.bin\electron . --no-sandbox --remote-debugging-port=9241
```

调试入口：`chrome://inspect` 或脚本连 `http://127.0.0.1:9241`。

## 三、改代码后重新生效

- 改扩展源码（`src/`、`entrypoints/`）：`pnpm build` 后重启壳即可（壳加载的是 `.output\chrome-mv3`）。
- 改壳（`client/shell/main.cjs`、`brand.cjs`）：无需构建，重启 electron 即生效。
- 常用校验：`pnpm test:for -- <路径>`、`pnpm verify:dev -- --compile`（依赖均已在 node_modules，离线可跑）。

## 四、注意事项

1. **不要**在离线机上执行不带 `--offline` 的 `pnpm install` / `npm install`——会因连不上 registry 而失败或超时；加 `--offline` 后 pnpm/npm 只读本地 store/缓存。
2. 若 `pnpm install --offline` 报缺包（比如你在别的分支改了 package.json），说明 store 里没有对应版本，需要回到有网机器重跑一次打包流程。
3. 默认翻译服务「局域网 Qwen4-35B」由壳启动时自动播种（隐藏窗口走 UI 自动化），首次启动约 10 秒后生效；服务地址在 `client/shell/brand.cjs` 顶部 `SEED_PROVIDER` 可改。
4. 本包不含 electron-builder 的 exe 打包缓存（nsis/winCodeSign）。如需在离线机上重打 Windows 安装包，请告知，补充约 300MB 缓存即可。
5. 测试 PDF 样例在 `repo\.scratch\original.pdf`（若未随包，用任意 PDF 即可）。
