# 更新记录

本项目是 [arisqz/PS5-GameLauncher](https://github.com/arisqz/PS5-GameLauncher) 的修改版（MIT，© 2026 Aris）。
本文件只记录**相对上游**的改动；上游原有的历史见 `git log` 与上游仓库的 release。

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号用[语义化版本](https://semver.org/lang/zh-CN/)。

## 与上游的关系

- 上游：`upstream` → https://github.com/arisqz/PS5-GameLauncher.git
- 本仓库：`origin` → https://github.com/manladybug/GameLauncher-zh.git
- 上游提交历史（含 Aris、Simon Lemay 的贡献）完整保留，未做 squash / rebase。
- 版本号从 fork 起点开始独立递增：本仓库 `2.1.0` 对应上游 `2.0.0`。

**同步上游：**

```bash
git fetch upstream
git merge upstream/main      # 有冲突时逐个解决，保留中文词条与封面修复
npm run test:runtime
```

合并后请在本文件补一条记录，说明吸收到上游哪个版本。

## [2.1.0] — 2026-12-11

fork 的首个版本，基于上游 `2.0.0`。

### 新增

- **简体中文界面**：`renderer/js/locales/zh.js` 词条表，`设置 › 系统 › 语言` 中可选择「简体中文」；
  默认跟随 Windows 语言，缺失词条回落到英文。
- **运行库一键修复**：`设置 › 运行库` 中可配置仓库地址与加载参数，**立即加载仓库**一键读入；
  游戏因缺 DLL（`0xc0000135`、`msvcp140.dll` 等）退出时自动提示并修复，替换前逐个备份。
  见 [docs/runtime-repair.md](docs/runtime-repair.md)。
- **方向键边界回绕**：上下长按到列表首尾先停在边界，再按一次同方向回绕到另一端；
  左右同理。滚轮与拖拽不触发回绕。见 `renderer/js/ui/dirwrap.js`。

### 修复

- **游戏封面变成白色卡片**（仅在高分辨率/大显存压力机器上复现）。原因是封面被解码成
  GPU 纹理独享的 `ImageBitmap`，合成器回收纹理后 Chromium 直接画一块不透明白色，
  页面无从察觉。现在像素由 2D 画布自己持有，探针按「无像素 / 整片高亮低方差」判定损坏，
  就地重画，连续失败则降级为 `<img>`；详见 [docs/artwork.md](docs/artwork.md)。
- 封面下载改为原子写（`.part` + rename）并按魔数校验图片类型，避免半截文件被当成封面缓存。
- 强制刷新封面不再「先删旧图再下载」，下载失败时保留上一张。

### 变更

- 自更新源由 `arisqz/PS5-GameLauncher` 改为本仓库，避免上游发版时把本构建覆盖掉；
  仓库尚无 release 时按「无更新」处理，不再报错。
- 打包脚本把 `LICENSE` 与 `CHANGELOG.md` 放进发布目录，setup 与便携 zip 都带许可文本。

### 署名

- 原始项目：arisqz/PS5-GameLauncher，© 2026 Aris，MIT。
- 上游历史中的贡献者：Aris、Simon Lemay。
- fork 维护：manladybug。
