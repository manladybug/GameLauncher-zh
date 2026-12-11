# PS5 Game Launcher

简体中文 | [English](README.md)

> 本文件是 [README.md](README.md) 的中文译本，随英文版同步更新；两者内容不一致时以英文版为准。

> **本项目是 fork。** 基于 [arisqz/PS5-GameLauncher](https://github.com/arisqz/PS5-GameLauncher)
> （MIT，© 2026 Aris），由 manladybug 维护。上游提交历史与作者（Aris、Simon Lemay）完整保留，
> 相对上游的改动见 [CHANGELOG.md](CHANGELOG.md)。本仓库的问题请提到本仓库的 issue，不要提到上游。

一个面向 Windows、以手柄为优先、界面仿 PS5 的游戏启动器：欢迎界面、主页轮播、快捷菜单、游戏内浮层和设置页的外观与动效都与主机一致。它会自动找到你 Steam、Epic、Xbox、Ubisoft 以及快捷方式文件夹里的游戏，抓取封面，并以全屏启动。

技术栈是 Rust（[Tauri](https://tauri.app)，运行在 Windows 的 WebView2 上）加原生 HTML、CSS、JavaScript（无框架、无构建步骤），另有一个很小的原生辅助程序，负责浏览器做不到的 Windows 功能。从 1.3.0 起，它的内存占用约为早期 Electron 版本的一半。

> 本项目与 Sony Interactive Entertainment 无隶属关系，也未获其认可。"PlayStation" 与 "PS5" 是 Sony Interactive Entertainment Inc. 的商标。游戏美术资源版权归各自权利人所有。

https://github.com/user-attachments/assets/b1225c41-ed9a-46b6-9e3b-d2af737d7b90

![主页](docs/screenshots/home.png)

| 欢迎界面 | 快捷菜单 |
| --- | --- |
| ![欢迎界面](docs/screenshots/welcome.png) | ![快捷菜单](docs/screenshots/quick-menu.png) |
| **游戏库** | **设置** |
| ![游戏库](docs/screenshots/library.png) | ![设置](docs/screenshots/settings.png) |

## 功能

- **欢迎界面**：一束聚光、漂浮的粒子、"Welcome Back"，以及一排可选择的用户。选中用户后场景清空，主页自行搭建起来：卡片从中间生长出来，游戏美术图淡入，顶栏落到位置。
- **主页轮播**：选中的游戏卡片放大，其美术图铺满屏幕，下方是 logo、简介、**开始游戏**、**…**（选项）和活动卡片。
- **游戏库**：轮播的最后一张卡片，含"我的收藏""最爱""媒体""已隐藏"分页，支持排序与筛选。
- **快捷菜单**：按手柄的 Guide / PS 键（或键盘 Home / F1）呼出，含当前游戏、正在播放、通知，以及声音、屏幕、蓝牙、配件、派对、电源等面板。**自定义**决定它显示哪些内容。
- **游戏内浮层**：同一个快捷菜单叠在运行中的游戏之上，带 **关闭游戏**。浮层打开时，未使用反作弊的游戏会被暂停。
- **继续**：有游戏在运行时，"开始"变成"继续"，把游戏切回前台。同一时间只运行一个游戏。
- **设置**：每个分类一页左右分栏，PS5 风格，覆盖在动态主题背景上。开头是 **用户指南**，讲 Discord 怎么连、SteamGridDB 封面怎么配、显示器在"亮度"里不出现时怎么办。
- **语言**：English、Deutsch、Español、Português、Français 和简体中文（**设置 › 系统 › 语言**）。默认跟随 Windows 语言。
- **运行库**：一份免费可再发行组件（Visual C++、DirectX）与 DLL 的仓库，地址和加载参数在 **设置 › 运行库** 中配置。**立即加载仓库**一键读入；游戏因缺 DLL 报错退出（`0xc0000135`、`msvcp140.dll` 等）时会自动发起修复 —— 可以要求确认，也可以直接执行。每替换一个文件都会先备份。详见 [docs/runtime-repair.md](docs/runtime-repair.md)。
- **Windows 控制**：
  - 播放中的媒体（含封面）；
  - 系统音量与静音；
  - **输出设备**（Windows 播放设备）；
  - 通过 DDC/CI 调节显示器亮度，按显示器名称列出；
  - 夜间模式；
  - 蓝牙：配对、连接与移除设备。
- **派对与消息（Discord）**：查看语音通话里有谁，静音、闭音、退出、调节音量。新的私信和提及会弹通知（在游戏里也弹）；快捷菜单里的 **消息** 显示最近的会话与最新消息。Discord 的本地接口不能发消息，所以 **在 Discord 中回复** 会打开对应会话。
- **通知**：设置 › 通知 可开关弹窗、设定停留时长、是否显示预览，并按类型（Discord、派对、手柄、游戏、库、系统）分别选择"总是显示""游戏中隐藏"或"从不显示"。游戏运行时，弹窗浮在游戏之上，不抢焦点。
- **音效主题**：直接在启动器里浏览并下载 Steam Deck 音频包（界面音效与菜单音乐），来源 [deckthemes.com](https://deckthemes.com/packs?type=AUDIO)；也可以从 .zip 或文件夹安装（设置 › 声音 › 音效主题）。
- **手柄透传**（可选）：装上 [HidHide](https://github.com/nefarius/HidHide) 与 [VIIPER](https://github.com/Alia5/VIIPER) 后，游戏拿到一个虚拟 DualSense，由启动器用你的真手柄喂给它；当快捷菜单或启动器在前台时它会静默，游戏因此不再对菜单按键有反应。震动、灯条和玩家灯会回传。见 用户指南 › 游戏内手柄。
- **焦点特效**：选中项外圈有一道光环绕，片刻后有一道高光扫过；在列表中移动时，新的一行会掠过一道柔和的光波，和 PS5 上一样。
- 合成界面音效、可选的氛围音乐，以及屏幕键盘。

## 下载

从 **Releases** 页面获取最新版本：

- `PS5-Game-Launcher-Setup-x.y.z.exe`：安装包，创建开始菜单和桌面快捷方式。推荐。
- `PS5-Game-Launcher-x.y.z-win-x64.zip`：免安装。解压到任意位置，运行 `PS5 Game Launcher.exe`。

支持 Windows 10 与 11（64 位），依赖 Microsoft Edge WebView2 运行时 —— Windows 11 自带，缺失时安装包会补上。安装版和 zip 版都能通过 **设置 › 系统 › 软件更新** 自行更新。构建产物没有代码签名，首次运行时 Windows SmartScreen 可能提示 *"Windows 已保护你的电脑"*，选择 **更多信息 › 仍要运行**。

## 从源码构建

需要 [Node.js](https://nodejs.org) 20 或更新版本，以及 Windows 上的 [Rust](https://rustup.rs)（stable，MSVC 工具链）。

```bash
npm install
npm run rust
```

- `npm run rust` 构建并启动调试版（它从磁盘读取 `renderer/`，改动后刷新页面即可生效；DevTools 协议端口 9334）。加 `-- -- --windowed` 可用窗口模式启动，而不是全屏。
- `npm run dist:rust` 把发布版构建到 `dist/rust/`：安装包、便携 zip 与 `latest.yml`（三个都要上传到 release；应用内更新器需要 `latest.yml` 里的校验和）。安装包需要 [NSIS](https://nsis.sourceforge.io)（默认安装目录、PATH、Tauri 或 electron-builder 的缓存，或设置 `MAKENSIS` 环境变量）；没有它仍能得到 zip。发布版会带上本机生成的 PS5 资源（`main/localassets.json`），放在 exe 旁的 `ps5assets` 文件夹里 —— 这些文件从不进 git。发布用的副本（`scripts/release-assets.js`）去掉了 Explore 选项卡的动态背景，并把大体积 PS5 音效（菜单音乐、开机音）转成 256 kbps 的 Ogg Opus，用 Electron 自带的 Chromium 编码，所以要先跑一次 `npm install`。
- Electron 版仍可用 `npm start` / `npm run dist` 从同一份 `renderer/` 运行，但正式发布走 Rust 版。两者的对应关系见 `src-tauri/PORTING.md`。

原生辅助程序（`main/native/syshelper.exe`）会在每次构建前由 `syshelper.cs` 自动编译。它用的是 Windows 自带的 C# 编译器，不需要 Visual Studio 或 .NET SDK。要手动重建，执行 `npm run build:native`。

## 添加游戏

游戏来自五个来源，启动时都会重新扫描，每个来源都可以在 **设置 › 库** 中单独开关。

| 来源 | 如何找到 |
| --- | --- |
| **快捷方式文件夹** | **设置 › 库 › 添加文件夹…**（也可以把文件夹拖到窗口上）。识别 `.lnk`、`.url`（含 `steam://rungameid/…`）、`.exe`、`.bat`、`.cmd`。不含快捷方式的子文件夹按安装目录处理，取其中最有可能是游戏的那个 `.exe`。 |
| **Steam** | 从注册表读安装路径，再读 `libraryfolders.vdf` 与所有 `appmanifest_*.acf`。游玩时长与最近游玩时间来自 Steam 的 `localconfig.vdf`。 |
| **Epic Games** | 读取启动器的 `.item` 清单文件。 |
| **Xbox / 微软商店** | 通过 Windows 找出已安装的游戏包（PC Game Pass 与商店游戏，即带 `MicrosoftGame.config` 的那些）。 |
| **Ubisoft Connect** | 从注册表读取 Ubisoft Connect 的安装列表。 |

你也可以把快捷方式或可执行文件拖到窗口任意位置。

### 封面

启动器会为每个游戏查找对应的 Steam 应用（Steam 游戏直接对应，其他游戏按名称搜索 Steam 商店）。随后下载：

- hero 大图（全屏背景）；
- logo；
- banner 与盒装封面；
- 简介、开发商、发行商、发售日期与截图。

这些来自 Steam 的公开商店接口与 CDN，不需要账号或密钥。

可选：在 **设置 › 库 › 封面** 里填入免费的 [SteamGridDB](https://www.steamgriddb.com/profile/preferences/api) API key，非 Steam 游戏的封面会更好。

如果某个游戏匹配错了，用 **… › 更改封面 › 在 Steam 上查找…** 选对的那个。也可以用图片文件自定义卡片、背景或 logo。

## 操作

| 操作 | 手柄（Xbox / PlayStation） | 键盘 |
| --- | --- | --- |
| 移动 | 十字键 / 左摇杆 | 方向键 |
| 选择 | A / ✕ | Enter |
| 返回 | B / ○ | Esc / Backspace |
| 选项（…） | Menu / Options | O 或右键 |
| 快捷菜单 | Guide / PS 键 | Home 或 F1 |
| 游戏内浮层 | Guide / PS 键 | Ctrl+Alt+Home |
| 切换"游戏 / 媒体"分页 | LB / RB、L1 / R1 | Q / E |
| 搜索 | — | S |
| 全屏 | — | F11 |

鼠标同样可用：点击选择，滚轮滚动轮播，右键打开选项。

## 用户

欢迎界面会列出你的用户。**添加用户** 可以新建一个；对某个用户按 **选项** 可以改名、选头像、换颜色或删除。用户只有自己的名字和头像，游戏与设置是共享的。欢迎界面可以在 **设置 › 系统** 中关闭。

## 游戏启动时

**游戏是怎么启动的。** 启动器尽量直接启动游戏，能到哪一步取决于各商店的限制：

- **Xbox / 微软商店：** 由 Windows 启动游戏包本身，不会打开 Xbox 应用。Windows 仍会先检查游戏更新，需要时会弹出它自己的更新窗口。
- **Steam：** 用 `steam.exe -silent -applaunch` 启动。Steam 游戏必须让 Steam 运行，但它会藏在托盘里，窗口不会出现。
- **Epic Games：** 走 Epic 的静默启动。Epic 启动器在后台运行且不显示窗口，所以游戏仍能拿到 Epic 登录态。
- **Ubisoft Connect：** 经由 Ubisoft Connect 启动，育碧游戏需要它。
- **快捷方式与可执行文件：** 直接启动。

每个 Steam、Epic 或 Ubisoft 游戏还有 **… › 启动方式**：*自动*、*直接启动*（用游戏自己的可执行文件，不经过商店）或 *通过商店*。**设置 › 系统 › 游戏启动 › 直接启动游戏** 会让"自动"对可离线运行的 Epic 游戏直接启动。联网游戏通常需要商店来登录，有些游戏还会自己通过商店重启。像 Heroic 那样在启动器内登录 Epic 后完全直连的方式尚未支持。

**设置 › 系统 › 游戏启动** 决定启动器在游戏启动后做什么：最小化、保持打开，或关闭。它会等到游戏窗口真正出现在屏幕上，所以你不会在游戏还在加载时就掉回桌面。游戏关闭后，启动器回到前台（可以关掉这个行为）。

不少联机游戏会先弹一个小反作弊窗口（Easy Anti-Cheat、EA Javelin、BattlEye）。这些不算游戏本体。"正在启动…"界面会一直置顶，直到真正的游戏窗口出现，因此反作弊窗口会在它后面打开。如果中途有别的东西需要你处理 —— 商店登录、更新、反作弊报错 —— "正在启动…"会在几秒后让位。随时可以按返回关掉它。

## 原生辅助程序

网页视图自己做不到的事，交给 `main/native/syshelper.exe` —— 一个通过 stdin/stdout 与应用通信的小型 C# 程序：

- **媒体：** Windows 媒体会话，与音量浮出面板同源。
- **音量与输出设备：** Core Audio。选择输出设备会把它设为 Windows 默认播放设备。
- **亮度：** DDC/CI，笔记本屏幕走 WMI。
- **夜间模式：** 与 Windows 自己的开关写入同一项设置。
- **蓝牙：** Windows 的无线电、配对与音频连接接口。
- **手柄：** 被动读取 Guide / PS 键，走 XInput 与 HID。
- **游戏：** 找到正在运行的游戏，在菜单打开时暂停它，切到前台，以及关闭它。

如果亮度显示"不支持"，请在显示器自带的菜单里打开 **DDC/CI**。经过某些扩展坞和 KVM 切换器时也不起作用。

## 游戏内浮层

浮层是一个独立的、透明且置顶的窗口。它**不会注入游戏**，也从不读取游戏内存或打开游戏进程句柄：

- Guide 键的读取方式与任何手柄工具相同；
- 正在运行的游戏从 Windows 进程列表中查找；
- **关闭游戏** 是请求游戏窗口关闭，等同于点 ✕；只有在五秒后游戏仍在运行时才强制结束。

它在无边框和窗口化游戏上都能显示，在 Windows 10/11 上对多数"全屏"游戏也可以。真正的独占全屏游戏在浮层打开时可能会最小化。

**暂停。** Windows 没有安全的方法阻止某个游戏读取手柄。所以当菜单挡在运行中的游戏前面时，启动器会挂起游戏进程，等你回来再恢复。以下情况**从不暂停**：

- 游戏目录里有**反作弊**文件（Easy Anti-Cheat、BattlEye 等）；
- 游戏当时**已连接到服务器**；
- 游戏启动**不到 15 秒**。

可以按游戏单独修改（**… › 菜单中暂停**），也可以在设置里整体关闭。如果启动器崩溃，辅助程序会在退出前恢复游戏。

**仍会对手柄有反应的戏。** 菜单打开时，浮层持有键盘与窗口焦点，因此只在窗口前台读取输入的游戏会停止响应。但有些游戏在后台也读手柄。这类游戏如果没被暂停（反作弊、联网，或"菜单中暂停"设为从不），它仍会收到按键 —— 不装驱动，Windows 无法把某个手柄对某个程序隐藏。模拟器请使用它们自己的"窗口失去焦点时暂停"选项（如果有）。

如果在游戏里按 Guide 没反应，检查是不是 Steam Input 或 Xbox Game Bar 把它截走了。

## Discord 派对设置

Discord 只允许应用的所有者控制你的语音，所以你需要自己创建一个应用。免费，大约两分钟。

1. 打开 [Discord Developer Portal](https://discord.com/developers/applications)，点 **New Application**，名字随意。
2. 在 **OAuth2** 下复制 **Client ID**，重置并复制 **Client Secret**，把重定向地址设为 `http://localhost`。
3. 在启动器中进入 **设置 › 用户与账号 › Discord**，填入这两个值，选择 **连接到 Discord**。
4. 在 Discord 中确认 **Authorize**。

密钥与登录令牌都按你的 Windows 账户加密保存。

## 你的数据

设置、游戏库、封面缓存和头像保存在 `%APPDATA%\PS5 Game Launcher`。**设置 › 存储** 可以直接打开这个文件夹。

如果你在它还叫 *ClaudeLauncher* 的时候用过，首次启动本版本时会自动迁移数据目录。

## 故障排查

- **启动后什么都没发生。** 在任务管理器里看看有没有 `PS5 Game Launcher.exe` 在运行。同一时间只允许一个实例，再次启动会把已在运行的那个切到前台。如果杀毒软件隔离了 `syshelper.exe`，请恢复它或添加例外 —— 媒体、音量、亮度、蓝牙和浮层都依赖它。
- **"Windows 已保护你的电脑"。** 构建产物没有签名，选择 **更多信息 › 仍要运行**。
- **窗口跑到屏幕外，或者太大。** 按 F11 在全屏与窗口之间切换。
- **游戏启动后立刻关闭，或 Windows 提示缺少 DLL。** 打开它的 **… › 修复运行库**，或者 **设置 › 运行库 › 修复缺失的库**：启动器会装上游戏需要的 Visual C++ 可再发行组件和 DirectX 运行时。架构从游戏的可执行文件读取。细节见 [docs/runtime-repair.md](docs/runtime-repair.md)。
- **某张游戏卡片显示的是颜色和名字而不是封面，或者是一张纯白卡片。** 封面被画在画布里，而浏览器（或者电脑休眠、窗口在后台、GPU 复位）可能在不通知页面的情况下把这些像素收回去 —— 只被塞入一张 GPU 位图的画布，会变回一整块白色（原理见 [docs/artwork.md](docs/artwork.md)）。现在封面画进 2D 画布，浏览器能自己恢复；启动器会在界面出现时、窗口获得焦点或被唤醒时，以及停留在屏幕上期间每 30 秒重新检查一遍，反复出错的画布会被换成普通的 `<img>`。这期间卡片绝不会是空白方块 —— 它始终保留该游戏自己的渐变底色和名字。不需要重启；如果文件本身丢了，用 **… › 刷新封面** 重新下载。

## 项目结构

```
src-tauri/            启动器（Rust，Tauri 2）
  src/main.rs         窗口、焦点、睡眠、启动与暂停游戏
  src/ipc.rs          页面发起的每一次调用（通道名与 main/ 一致）
  src/<name>.rs       每个 main/<name>.js 对应一个文件（library、scanner、monitor、overlay、updater…）
  installer/          NSIS 安装包（可就地接管 Electron 版安装）
main/                 Electron 主进程（早期构建；native/ 为两者共用）
  main.js             窗口、app:// 协议、IPC、启动与暂停游戏
  library.js          扫描 → 合并 → 元数据/封面流水线
  scanner.js          快捷方式文件夹、Steam、Epic
  metadata.js         Steam 商店搜索、资源、SteamGridDB、下载
  launcher.js         启动游戏
  runtime.js          运行库仓库：下载、校验、安装、备份
  runtime-catalog.json  随启动器发布的目录（schema 1）
  gamemonitor.js      找到运行中的游戏、游玩时长、关闭游戏
  overlay.js          游戏内浮层窗口（以及游戏之上的弹窗）
  soundpacks.js       音效主题：deckthemes.com 浏览、下载、解压
  system.js           通往 native/syshelper.exe 的桥
  discord.js          通过 Discord 本地 RPC 管道控制语音
  vdf.js              Valve KeyValues 解析器
  native/             syshelper.cs + build.cmd
renderer/
  index.html          启动器本体
  overlay.html        游戏内浮层（js/overlay.js）
  css/                base、home、library、settings、quickmenu、overlays、boot
  js/app.js           路由、输入分发、设置 → 界面
  js/views/           boot（欢迎）、home、library、hub、settings（含指南）、quickmenu、search、音效商店
  js/ui/              对话框、屏幕键盘、卡片、hero 美术、开机舞台、提示条、Discord 聊天
  js/input.js         键盘 / 手柄 / 鼠标 → 动作
  js/i18n.js          翻译（js/locales/：de、es、fr、pt、zh）
  js/runtime.js       运行库状态与修复对话框
  js/system.js        媒体、音量、输出设备、亮度、蓝牙状态
  js/profiles.js      欢迎界面上的用户
  js/sound.js         合成的界面音效与氛围音乐
scripts/
  build-native.js     按需编译原生辅助程序
  build-rust.js       发布：安装包、便携 zip、latest.yml
```

## 翻译

界面文案在代码里以英文书写，按英文原文在 `renderer/js/locales/<code>.js` 中查找。没有对应词条的会回落到英文。要新增一种语言，复制一份 locale 文件、翻译其中的值，然后把它加进 `renderer/js/i18n.js` 的 `TABLES` 与 `LANGUAGES`。

## 许可

[MIT](LICENSE)，© 2026 Aris。本项目沿用同一许可：原始版权声明保留在 `LICENSE` 中，MIT 声明必须随每一份软件副本分发 —— 本仓库构建的安装包与便携 zip 都会带上 `LICENSE`（安装包由 electron-builder 放入；zip 由 `scripts/build-rust.js` 放入）。

第三方组件保留各自的条款：`main/native/Concentus-license.txt`、`main/native/libVIIPER-licenses.txt`，以及打包产物中 Chromium 的 `LICENSES.chromium.html`。界面音效、字体与图标不通过本仓库再分发。

本项目由 manladybug 维护，**不是**原作者发布的官方版本。

## 署名概要

- 原始项目：[arisqz/PS5-GameLauncher](https://github.com/arisqz/PS5-GameLauncher)，© 2026 Aris，MIT。
- 随上游历史保留的贡献者：Aris、Simon Lemay。
- fork 维护者：manladybug。改动见 [CHANGELOG.md](CHANGELOG.md)。
- 与 Sony Interactive Entertainment 无隶属关系，也未获其认可。"PlayStation" 与 "PS5" 是 Sony Interactive Entertainment Inc. 的商标。游戏美术资源版权归各自权利人所有。
