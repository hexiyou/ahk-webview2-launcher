# QuickLaunch — AutoHotkey v2 + WebView2 快速启动器

用 AutoHotkey 做壳、用 HTML/CSS/JS 做界面、用 WebView2 做渲染引擎的 uTools 式快速启动器。
本项目的用途是**验证「AHK + WebView2 开发小工具」这条链路是否真的可行**，所以功能刻意做得小、
但链路是完整的（无边框窗口、外部配置、搜索、图标、全局热键、JS↔AHK 双向通信）。

![screenshot](docs/screenshot.png)

> 分组胶囊 + `>` 命令模式 + webhook 响应面板（真实 GitHub API 返回，JSON 自动着色）：
>
> ![webhook](docs/screenshot-webhook.png)

---

## 一、结论

**可行，而且很成熟。**

### 1. AutoHotkey 能引用 WebView2 吗？

能。但**不能用 `Gui.AddActiveX` 那种方式**——WebView2 不是注册到 COM 的 ActiveX/OCX 控件，
系统里没有它的控件类。它对外只暴露一组「非注册」的 COM 接口，必须走这条路：

```
WebView2Loader.dll
  └─ CreateCoreWebView2EnvironmentWithOptions()      → ICoreWebView2Environment
       └─ CreateCoreWebView2Controller(hwnd)         → ICoreWebView2Controller（把浏览器合成到你的窗口上）
            └─ get_CoreWebView2()                    → ICoreWebView2（Navigate / ExecuteScript / WebMessage…）
```

AHK 靠 `DllCall` + 手写 COM vtable 索引就能完成全部调用，没有任何"底层做不到"的地方。
本项目直接使用社区库 [thqby/ahk2_lib · WebView2](https://github.com/thqby/ahk2_lib/tree/master/WebView2)（MIT），
它已经把 2000 多行 COM 接口定义封装好了，目录里已内置，开箱即用。

**两个前置条件**（缺一不可）：

| 依赖 | 说明 |
|---|---|
| WebView2 Runtime | Win11 自带；Win10 装过新版 Edge 一般就有。缺了去微软官网装 Evergreen Runtime |
| `lib\WebView2Loader.dll` | 微软 SDK 里的加载器，**位数必须和 AHK 一致**（本项目用 64 位 AHK → `x64` 的 dll） |

### 2. 四条需求逐条结论

| 需求 | 结论 | 实现方式 |
|---|---|---|
| ① 无边框 + 网页 UI | ✅ 可行 | `Gui('-Caption +ToolWindow')` + `SetWindowRgn` 圆角 + 页面自绘标题栏；拖拽用 WebView2 原生非客户区支持（`IsNonClientRegionSupportEnabled` + CSS `-webkit-app-region: drag`），由系统移动循环搬窗口 |
| ② 外部配置数据源 | ✅ 可行 | 条目全在 `config.json`（名称/关键词/图标/类型/路径/参数/置顶）；AHK 侧设置放 `launcher.ini` |
| ③ 搜索框 + 常用卡片 | ✅ 可行 | 纯前端实现：输入即时过滤 + `↑↓` 选择 + `Enter` 启动 + 置顶卡片 |
| ④ 全局热键呼出 | ✅ 可行 | `Hotkey()` 动态注册，热键写在 ini 里，改配置即换键 |

### 3. 本机实测结果

环境：Windows 10 19045 / Edge WebView2 Runtime 156.0.4314.50 / AutoHotkey v2.0.31（64 位）

| 验证项 | 结果 |
|---|---|
| WebView2 控制器创建、内核版本读取 | ✅ `156.0.4314.50` |
| 无边框窗口 + 圆角 + 页面渲染 | ✅ 见截图 |
| JS → AHK（`postMessage`） | ✅ 收到 `ready` / `icons` / `run` |
| AHK → JS（`PostWebMessageAsJson`） | ✅ 图标映射回传成功 |
| 从 exe 自动提取图标（GDI+ 转 PNG） | ✅ 记事本/cmd/PowerShell/画图/资源管理器 均为真实图标 |
| 页面搜索过滤 | ✅ 输入 `pow` → 只剩 PowerShell |
| 拼音 / 首字母 / 跳字模糊 | ✅ `jsb`、`jishiben` → 记事本；`npad` → 记事本（`node tests/search.test.js` 58 条全绿） |
| 参数态 `Tab` 补目录 | ✅ 真窗口里输入 `C:\Win` 按 Tab → `C:\Windows\` |
| 参数态 `→` 补历史 | ✅ 先跑一次 `8.8.8.8`，再输入 `8.8` 按 `→` → `8.8.8.8` |
| 使用频率落盘 | ✅ `usage.json` 出现 `{"http-geo":{"n":1,...}}`，空查询时该条目排到第一 |
| UNC 共享上的 exe / bat / 图标 / 参数 | ✅ 真去 `\\localhost\…` 跑（`node tools/unc-check.js`），见「局域网共享」一节 |
| 下载二进制文件 | ✅ 本地起 HTTP 服务，286 字节二进制**逐字节一致**（含全部 256 种字节值 + 中文）；`skip`/`overwrite`/`.bak`/404 全按预期（`node tools/dl-check.js` 22 项） |
| 拉取在线配置 | ✅ 拉到正常 JSON 会替换并留 `.bak`；拉到 HTML 错误页会拒绝覆盖（同一脚本 T8/T9） |
| 点击条目 → 真的启动程序 | ✅ 通过 `cmd /c echo ok>…` 生成了目标文件 |
| 全局热键 `Ctrl+Alt+Space` 显隐 | ✅ 用 `keybd_event` 模拟真实按键，窗口 visible 1→0→1 |

> 后面几项不是"看起来对"，是 `node tools/e2e.js` 用真窗口、真 WebView2、真 AHK 桥接跑出来的
> （18 步，日志见 `_e2e.log`，跑完自动退出）。UNC 那几项由 `node tools/unc-check.js` 单独跑，
> 它会真的启动共享上的进程；下载那两项由 `node tools/dl-check.js` 跑，自己起本地 HTTP 服务，
> 不联网、不碰仓库里的文件。

---

## 二、跑起来

```
双击 run.bat
```

- 想从终端用，用同目录的 `ql.cmd`（`ql run 记事本` 之类），见「六、命令行」。把项目目录
  加进 `PATH` 之后就能在任何地方直接敲 `ql`。
- 项目自带免安装的 AHK v2 运行时（`runtime\AutoHotkey64.exe`），不装 AHK 也能直接跑；
  如果你本机已装 AutoHotkey v2，`run.bat` 找不到 runtime 时会用系统关联打开 `launcher.ahk`。
- 首次运行会生成 `.webview2\` 目录（WebView2 的缓存/用户数据，可随时删）。

### 操作与退出

| 操作 | 结果 |
|---|---|
| `Ctrl+Alt+Space` | 全局显隐（热键由 `launcher.ini` 的 `Hotkey` 决定） |
| 输入关键词 | 实时过滤（拼音 / 拼音首字母 / 跳字模糊都能命中）；`↑` `↓` 选择，`Enter` 启动 |
| `↑` `↓` 选好某条后按 `空格` | 给**选中的那一条**填参数（不用先把名字打完，见「运行时参数」） |
| 把文件拖进窗口 | 路径直接填进去，等价于手输（含空格自动补引号）；细节见「运行时参数」与踩坑 51 |
| `>` 开头 | **命令模式**：只搜 `cmd` / `ahk` / `webhook` / `download` 这几类「动作」条目 |
| `@分组` | 只看某个分组；支持前缀匹配（`@n` 命中 `net`），`term` 为空就是列出整组 |
| `@net>ip` | 分组 + 命令模式，可叠加 |
| `Tab` | 非参数态：在当前范围里开关命令模式（`ip` ⇄ `>ip`，`@net ip` ⇄ `@net>ip`），**选中的那行会跟着保留** |
| **条目名后打空格** | 进入**参数态**：后面输入的内容是本次运行的参数（见下方「运行时参数」） |
| 参数态 `→` | 用最近一次的历史把当前前缀补全（`8.8` → `8.8.8.8`） |
| 参数态 `Tab` | 路径类参数补目录（`C:\Win` → `C:\Windows\`） |
| 点分组胶囊 | 等价于输入 `@分组`，会自动保留关键词与命令模式 |
| 底部「拉取在线配置」 | 弹层里填网址，下载远端 `config.json` 覆盖本地（先校验再替换，原文件留 `.bak`），见「拉取在线配置」 |
| `Esc` | 逐层退：关结果面板 → 退出参数态 → 清空查询 → 隐藏窗口 |
| 标题栏 `—` / `✕` | **只隐藏，不退出**（否则全局热键就唤不出来了） |
| 托盘图标右键 | 编辑配置 / 重载配置 / 重启软件 / 退出软件 |
| 托盘 → 退出软件 | **唯一真正退出程序的入口** |

> 程序是靠托盘常驻的：关掉窗口只是隐藏，热键随时能唤回；想彻底关掉就用托盘菜单的「退出软件」。

---

## 三、目录结构

```
wv2-launcher/
├─ launcher.ahk          主程序：无边框窗口 + WebView2 宿主 + 热键 + 启动逻辑 + 图标提取 + 目录补全 + 定时调度
│                        （HTTP 执行器也在里面：`--webhook <spec>` 分支，见「四、webhook 类型」）
├─ ql.cmd                命令行入口（ql run …），投递给已运行的实例，不自己起窗口
├─ launcher.ini          AHK 侧设置：热键/尺寸/圆角/行为
├─ .gitattributes        行尾统一：文本 LF、`.bat`/`.cmd` CRLF、DLL/EXE/图片按二进制处理
├─ config.json           数据源：应用条目 + 分组 + 定时任务（前端读取解析）
├─ usage.json            使用记录：次数 / 上次时间 / 参数历史（首次启动自动生成）
├─ machine.ini           本机设备指纹：机器码缓存 + 本机盐（首次启动自动生成，换硬件后 --machine-refresh）
├─ sched.log             定时任务的执行记录（配了 schedules 才会有，一行一条，见「七、定时调度」）
├─ ui/
│  ├─ index.html         界面结构
│  ├─ app.css            样式（亮色、圆角、卡片、列表、Toast）
│  ├─ pinyin.js          拼音表（自动生成，42KB，GB2312 6763 字）
│  ├─ fingerprint.js     设备指纹（纯 JS，无依赖，可单独抠出去给别的网页应用用）
│  ├─ vendor/
│  │  ├─ js-yaml.min.js  YAML 解析器（5.5.0，MIT，官方 UMD 产物）
│  │  └─ smol-toml.js    TOML 解析器（1.9.1，BSD-3，CJS 单文件 + IIFE 垫片）
│  └─ app.js             搜索打分/拼音/键盘导航/参数态/补全/与 AHK 通信
├─ lib/
│  ├─ WebView2/WebView2.ahk   thqby 的 WebView2 COM 绑定库（MIT）
│  ├─ ComVar.ahk / Promise.ahk  库的依赖
│  ├─ WebView2Loader.dll      x64 加载器（x86 版见 WebView2Loader_x86.dll）
│  ├─ libcurl-x64.dll         官方 libcurl 8.24.0（x64）：只在条目写了 bindIp 时加载；可删（见「webhook 类型」）
│  └─ curl-licenses/          libcurl 及其第三方组件的许可文本（随 DLL 一起分发）
├─ runtime/              免安装 AutoHotkey v2（可删，改用系统装的 AHK）
├─ tests/
│  ├─ args.test.js       参数/查询语义用例（39 条）
│  ├─ search.test.js     拼音/打分/频率/补全用例（58 条）
│  ├─ unc.test.js        UNC 路径用例（45 条）
│  ├─ download.test.js   download 类型用例（50 条，含 bindIp / resolve 归一化）
│  ├─ cli.test.js        命令行条目解析（id/名称/打分/歧义/--first，27 条）
│  ├─ sched.test.js      定时任务配置解析（at/every/days、runOnStart、非法条目，62 条）
│  ├─ enabled.test.js    条目停用归一化（enabled 缺省/false/写错，13 条）
│  ├─ hidden.test.js     条目隐藏归一化 + 交互池/命令行池的分界（27 条）
│  ├─ tpl.test.js        模板变量四条边界（替换范围/消耗/报错/转义，56 条）
│  ├─ json.test.js       JSON 树的行模型（层级/逗号归属/路径/空容器/截断，60 条）
│  ├─ keys.test.js       空格键语义 / 切范围保选择（14 条）
│  ├─ drop.test.js       file:// URI → 本地路径（中文/空格/UNC/坏转义，14 条）
│  ├─ jsonfile.test.js  jsonfile 类型：target 原样保留/类型标签/参数校验（20 条）
│  ├─ config-format.test.js  YAML/TOML：解析分派/Date 与循环引用/报错行列（39 条）
│  ├─ multipart.test.js multipart 归一化/模板替换/请求头不补 JSON/压平格式（40 条）
│  ├─ callback.test.js  _ql_callback：AHK 切片夹具 + 解析/计划/防环/运行时参数（71 条）
│  ├─ callback/         切片夹具：根/数组/深层同名/转义引号/字符串里的括号
│  └─ harness.js         从 app.js 抽取真实函数体的夹具
├─ tools/
│  ├─ gen-pinyin.ps1     从 pinyin-data 重新生成 ui/pinyin.js
│  ├─ e2e.js             端到端冒烟：真窗口 + 真桥接跑一遍，跑完自己退出
│  ├─ unc-check.js       UNC 专项实测：真去跑共享上的 exe/bat，读一遍 _unc.log
│  ├─ unc-probe.ahk      上面那个脚本注入到 launcher.ahk 副本里的检查项
│  ├─ dl-check.js        下载专项实测：本地起 HTTP 服务，验证字节一致性/跳过/覆盖/备份/bindIp/resolve（22 项）
│  ├─ dl-probe.ahk       上面那个脚本注入到 launcher.ahk 副本里的检查项
│  ├─ cli-check.js       命令行专项实测：真进程跑退出码/stdout/单实例/窗口可见性/停用与隐藏条目/模板（66 项）
│  ├─ out-check.js       控制台输出实测：AllocConsole 造真控制台，写进去再读回来比对
│  ├─ out-probe.ahk      上面那个脚本注入到 launcher.ahk 副本里的检查项
│  ├─ sched-check.js     定时调度实测：真等一个 at 时刻和一次 every，含 runOnStart 与 hidden 条目（29 项）
│  ├─ hdr-check.js       请求头动态值：抽出 AHK 函数单跑，用 crypto 对照摘要/HMAC/Base64/文件（87 项）
│  ├─ hdr-e2e.js         请求头动态值端到端：本地回显服务看真实收到的头（加 --exe 测编译版）
│  ├─ wh-cli-check.js    --webhook 的 --json/--body：真跑子进程，验输出与退出码（56 项，含 bindIp / resolve，加 --exe 测编译版）
│  ├─ jsonui-check.js    JSON 树真机渲染：注入 JS 点折叠/搜索/量缩进，并验证 hidden 条目不上界面（45 项）
│  ├─ jsonfile-check.js  jsonfile 真机全链路：真读盘、真渲染、点刷新时改文件看内容跟不跟（67 项）
│  ├─ mp-e2e.js          multipart 与模板读文件端到端：本地回显服务逐字节比对包体和文件（36 项）
│  ├─ cb-check.js        回调端到端：真请求 → 真回调 → 真起进程 / 防环 / 上限 / 参数与模板 / 回执不被弹框堵（29 项）
│  ├─ cfg-e2e.js         内置变量 {{@config}} 端到端：真发请求，服务端逐字节比对快照（18 项）
│  ├─ fp-e2e.js          设备指纹端到端：机器码（AHK）与浏览器指纹（页面）同请求、真发、真比对（21 项）
│  └─ build-exe.js       编译成 dist\QuickLaunch.exe 并按需组装运行目录（见「九、编译成 exe」）
├─ dist/                 编译产物（node tools/build-exe.js 生成，不入库）
├─ docs/screenshot.png
└─ run.bat               启动：有 QuickLaunch.exe 就起它，否则起 launcher.ahk
```

> 用例不是另写一份实现：它从 `ui/app.js` 里**抽取真实函数体**再跑，
> 所以改了实现不会出现"用例全绿但程序是坏的"。
>
> ```
> node tests/args.test.js      # 39 条
> node tests/search.test.js    # 58 条
> node tests/unc.test.js       # 45 条
> node tests/download.test.js  # 50 条
> node tests/cli.test.js       # 27 条（命令行解析/匹配/歧义）
> node tests/sched.test.js     # 62 条（定时任务配置解析，含 runOnStart）
> node tests/enabled.test.js   # 13 条（条目 enabled 归一化）
> node tests/hidden.test.js    # 27 条（条目 hidden 归一化 + 交互池/命令行池分界）
> node tests/tpl.test.js       # 92 条（模板变量四条边界 + 内置变量 {{@config}}）
> node tests/json.test.js      # 60 条（JSON 树的行模型）
> node tests/keys.test.js      # 14 条（空格认高亮行 / 切范围保选择，见踩坑 50）
> node tests/drop.test.js      # 14 条（file:// URI → 本地路径，见踩坑 51）
> node tests/jsonfile.test.js  # 20 条（jsonfile 的 target 原样保留 / 参数校验 / Tab 补全判定）
> node tests/config-format.test.js # 39 条（YAML/TOML 解析分派、Date 与循环引用、报错行列）
> node tests/multipart.test.js # 40 条（multipart 三种写法 / 模板替换 / 请求头 / 交给 AHK 的压平格式）
> node tests/callback.test.js  # 76 条（_ql_callback 的切片 / 解析 / 计划 / args·params / 响应模板 / 弹窗机制）
> node tests/finger.test.js    # 43 条（设备指纹：Edge 升级不变 / 什么变了必须变 / 缺信号兜底 / 接模板）
> node tools/e2e.js            # 会弹一个真窗口跑 22 步，跑完自动关
> node tools/unc-check.js      # 需要本机有可访问的 SMB 共享（脚本里写死 \\localhost\Users\…）
> node tools/dl-check.js       # 自己起一个临时 HTTP 服务，不联网、不碰仓库里的文件（22 项）
> node tools/cli-check.js      # 真进程跑一遍 ql：退出码/stdout/单实例/窗口可见性/停用与隐藏条目/模板（66 项）
> node tools/out-check.js      # 造一个真控制台验证输出（管道测不出控制台的坑，见踩坑 43）
> node tools/sched-check.js    # 真等一次定时触发，约 1 分钟（配了 schedules 才会写 sched.log；含 hidden 条目）
> node tools/cb-check.js       # 回调端到端：真请求、真回调、真起进程（29 项，会弹两个 1 秒自动关的提示框；沙箱主窗口在屏幕外，故走自绘那套）
> node tools/cfg-e2e.js        # {{@config}} 端到端：对象体 / 字符串体 / b64 头 / 与参数混用 / 拼错拦截（18 项）
> node tools/hdr-check.js      # 请求头动态值：时间戳/随机/环境变量/md5~sha512/Base64/HMAC/文件与 crypto 对照（87 项）
> node tools/hdr-e2e.js        # 真发一次请求，看服务端收到的签名头（加 --exe 测编译版）
> node tools/wh-cli-check.js   # --webhook --json/--body/bindIp/resolve：真进程跑一遍，验输出与退出码（56 项，加 --exe 测编译版）
> node tools/jsonui-check.js   # 真 WebView2 里点折叠/搜索/量缩进（加 --shot 停住方便截图）
> node tools/jsonfile-check.js # jsonfile 全链路：真读盘/树渲染/YAML+TOML/展开折叠/错误文案/刷新真的重读（67 项）
> node tools/mp-e2e.js         # multipart + {{#file}} 端到端：真发请求，服务端逐字节比对（36 项）
> node tools/build-exe.js      # 编译成 dist\QuickLaunch.exe（需要 Ahk2Exe，见「九」）
> ```

---

## 四、配置说明

### launcher.ini（AHK 侧）

| 键 | 默认 | 说明 |
|---|---|---|
| `Hotkey` | `^!Space` | 全局热键，AHK 语法：`^`Ctrl `!`Alt `+`Shift `#`Win |
| `Width` / `Height` | 820 / 580 | 窗口尺寸 |
| `CornerRadius` | 14 | 圆角半径，设 `0` 变直角（**直角时系统阴影会回来**，见"已知限制"） |
| `AlwaysOnTop` | 1 | 置顶 |
| `HideOnBlur` | 0 | 失焦自动隐藏（想要 Spotlight 手感就设 1） |
| `HideAfterLaunch` | 1 | 启动程序后自动隐藏 |
| `ShowOnStart` | 1 | 启动即显示（调试用，正式用可设 0） |
| `DevTools` | 1 | 允许 F12 开发者工具与右键菜单 |

### config.json（数据源）

```json
{
  "id": "vscode",              // 唯一标识
  "name": "VS Code",           // 显示名（也是搜索主字段）
  "subtitle": "代码编辑器",     // 副标题
  "keywords": ["code", "vsc"], // 额外搜索词（支持中英文）
  "icon": "C:\\...\\Code.exe", // 图标：exe 路径 / png|ico|svg 路径 / http(s) 地址 / emoji
  "type": "app",               // app | cmd | url | folder | ahk | webhook | download | jsonfile
  "target": "C:\\...\\Code.exe",
  "args": "",                  // 启动参数
  "workdir": "",               // 工作目录，相对路径按脚本目录解析
  "pinned": true,              // 是否进"常用"卡片
  "enabled": false,            // 临时停用（可选，默认 true），见下
  "hidden": false,             // 只在界面里隐藏，ql / 定时任务照旧（可选，默认 false），见下
  "accent": "#4f8cff"          // 卡片/头像的强调色（可选）
}
```

`type` 语义：

- `app` —— 启动 exe，`target` 支持 `shell:` / `ms-` 协议（如 `ms-calculator:`）
- `cmd` —— `cmd /s /k "<target> <追加参数>"`，`target` 是**一整条命令行**（不带 `cmd`），
  如 `ipconfig /all`、`echo hi && echo bye`。**别自己再写 `cmd /k`**，那是两层 cmd，
  `&&` 还得转义成 `^&^&` 才能活到内层。`/k` 跑完不关窗口、进程不会退出（见踩坑 49）
- `url` —— ShellExecute 打开（网址、自定义协议）
- `folder` —— 用资源管理器打开目录
- `ahk` —— 用当前 AHK 运行另一个 .ahk 脚本
- `webhook` —— 发 HTTP 请求，把响应显示在面板里（见下方「webhook 类型」）
- `download` —— 下载小文件并保存到本地（见下方「download 类型」），是 `webhook` 的变种：
  联网逻辑完全一样，只是响应体按**二进制**写进文件而不是显示在面板里
- `jsonfile` —— 读**本地**一个配置文件（JSON / YAML / TOML，按扩展名选解析器）并显示成树
  （见下方「jsonfile 类型」）。**不联网、不发请求**，借的是 `webhook` 那套 JSON 树 /
  `Ctrl+F` / `jsonPath`，只是数据来自磁盘

顶层除了 `items`，还可以有 `groups`（分组，见下）和 `schedules`（定时任务，
见「[七、定时调度](#七定时调度)」）。两个都是可选的，不写就是没有。

> **`args` 有两处，同名不同义**，这是最容易搞混的一条：
> - `items[].args` —— 条目自己的**固定参数**，写在配置里，每次运行都带
> - `schedules[].args` / `ql run x --args "…"` —— **本次运行**的参数，临时给
>
> 它俩是"前缀 + 追加"的关系，不是覆盖。所以 `schedules` 里写
> `"args": "/k echo 你好"` 不会"替换掉"条目原来的命令，只会拼在后面 ——
> 定时任务要跑一条独立命令，就**单独建一个条目**，`schedule` 里只写 `run`。

### 停用条目（`enabled`）

想临时关掉一条配置、又不想删掉它（参数、历史、备注都还在），就在那条上加
`"enabled": false`：

```json
{ "id": "sync", "name": "同步配置", "type": "download", "enabled": false, "...": "..." }
```

停用的语义是**当它不存在**：

| 地方 | 表现 |
|---|---|
| 主界面搜索 / 分组胶囊 / 常用卡片 | 不出现 |
| `ql list` / `ql <关键词>` | 搜不到，`list` 直接返回"没有匹配的条目"（退出码 1） |
| `ql run <id 或名称>` | 报"没找到匹配的条目"（退出码 1），**不会执行**，`--first` 也救不了 |
| 定时任务 | 同上：任务照常触发，但取不到条目，`sched.log` 记一行 fail |

几条约定：

- 这个字段**可选**，不写就是 `true`，老配置一个字都不用改。
- 只有布尔 `false` 才算停用。写成 `"false"`（字符串）、`0`、`null` 一律按**启用**处理 ——
  手写 JSON 容易多敲引号，与其猜成停用让人对着配置找半天，不如当写错照常跑。
- 界面**没有**开关，改这个只能手改 `config.json`；改完点窗口底部的「重载配置」
  （或托盘「重载配置」）即时生效，不用重启。
- 重载时的提示会带上数量：`配置已更新，共 12 项（3 项已停用）`；两种都配了就是
  `共 15 项（3 项 hidden、1 项已停用）`。

### 隐藏条目（`hidden`）

`enabled` 回答的是"这条还要不要"。但有一类条目不是不要了，而是**平时不用手点**：
每天拉一次配置、清日志、报心跳、备份。它们必须存在、必须被定时器调到，
只是不该占着搜索框 —— 那就加 `"hidden": true`：

```json
{ "id": "sync-cfg", "name": "同步配置", "type": "download", "hidden": true, "...": "..." }
```

两种"看不见"的差别就是这张表：

| 地方 | `enabled: false` | `hidden: true` |
|---|---|---|
| 主界面搜索 / 分组 / 常用卡片 | 不出现 | **不出现** |
| 列表空的时候 | — | 会补一句「另有 N 项设了 hidden」，免得以为配置丢了 |
| `ql list` / `ql <关键词>` | 没有 | **照旧列出**（结果里带 `"hidden": true`） |
| `ql run <id 或名称>` | 没找到（退出码 1） | **照旧执行** |
| 定时任务 | 取不到条目，`sched.log` 记 fail | **照旧触发**，日志里正常记 ok |

一句话：`enabled:false` 是"**当它不存在**"，`hidden:true` 是"**别在界面上烦我**"。

几条约定：

- 只有布尔 `true` 才算隐藏（`"true"`、`1` 一律当没写）。方向和 `enabled` 刻意相反：
  `enabled` 写错只是多跑一条，`hidden` 写错会让人在界面上彻底找不着它。
- 两个一起写等于停用 —— `enabled:false` 在更早一步就把条目剔掉了，`hidden` 管不着它。
- `pinned: true` 对 hidden 条目无效，否则常用卡片会把它又摆出来。
- 界面里没有"临时显示一下"的开关。要手动跑一次就 `ql run <id>`；想让它回到界面，
  改 `hidden` 再重载配置。
- 重载提示会带上数量：`配置已更新，共 15 项（3 项 hidden、1 项已停用）`。
- 隐藏条目**仍然参加模板体检**：`{{x}}` 拼错照样在重载时提醒 ——
  后台任务悄悄不跑了，比界面上多一条更麻烦。
- 一个副作用值得知道：`ql` 的模糊匹配也包含 hidden 条目。所以 `ql run 维护`
  如果同时命中一条可见条目和一条隐藏条目，会按"歧义"报错（退出码 2），写全 id 即可。
  这是有意的 —— 宁可报歧义，也不替人猜该跑哪条。

### 分组（`groups` + 条目的 `group`）

```json
{
  "groups": [
    { "id": "sys",  "name": "系统" },
    { "id": "net",  "name": "网络" },
    { "id": "tool", "name": "工具" }
  ],
  "items": [
    { "id": "ip-config", "group": "net", "name": "查看本机 IP", "...": "..." }
  ]
}
```

- 分组**只影响过滤**，不影响启动；空分组不会显示胶囊。
- 条目没有 `group` 字段就归「未分组」；`groups` 不写也能跑（老配置直接兼容，只是没有胶囊栏）。
- 搜索框里的 `@net` 就是点这颗胶囊的等价写法，`@n` 也能命中（前缀匹配）。

### 搜索与排序（拼音 / 模糊 / 使用频率）

三层能力，全部在前端离线完成，不需要联网、不需要给 `keywords` 堆拼音：

**1. 拼音** —— `ui/pinyin.js` 内置 GB2312 常用汉字（6763 个）的拼音表（42KB）。
每个条目自动派生「全拼」和「首字母」两个隐藏搜索字段：

| 输入 | 命中 | 说明 |
|---|---|---|
| `jishiben` | 记事本 | 全拼 |
| `jsb` | 记事本 | 首字母 |
| `chagong` / `cgw` | 查公网 IP | 全拼前缀 / 首字母前缀 |
| `jishib` | 记事本 | 全拼前缀 |
| `npad` | 记事本 | 跳字模糊（`notepad`） |

多音字取第一个读音，`ü` 记作 `v`（`绿` → `lv`、`旅行` → `lvxing`）。
GB2312 以外的生僻字没有拼音，只按字面匹配（不会报错）。
拼音数据来自 [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data)（MIT），
要重新生成就 `powershell -File tools\gen-pinyin.ps1 -Src pinyin.txt`（源文件可从该仓库下载）。

**2. fzf 风格打分** —— 每个条目按字段打分取最高值，档位是硬边界：

| 命中方式 | 分数 |
|---|---|
| 名字全等 | 100 |
| 全拼全等 / 首字母全等 | 97 / 93 |
| 名字前缀 | 92 |
| 名字子串（越靠前越高） | 83 ~ 70 |
| 跳字模糊 | ≤ 66 |
| keywords 全等 | 85 |
| 副标题 / `target` / `args` | ≤ 62 / 58 / 50 |

- 「真子串」永远压着「跳着命中」，精确输入不会被模糊结果挤下去。
- 空格分隔的多个词仍是 **AND**（`查看 ip` 能命中「查看本机 IP」，有一个词不中就整条不中）。
- `target` / `args` 只做「全等 / 前缀 / 子串」，**不开放模糊** —— 路径太长，一放开就是满屏噪音。

> **和参数态会不会冲突？不会。**
> 打分只决定**列表顺序**，不参与「要不要进参数态」的判断。进参数态那一步仍然只认
> 「完整名字 / 关键词 / 词边界上的唯一前缀」（`uniqueMatch()`），和模糊匹配完全解耦。
> 所以不会出现"打 `vs c` 结果被模糊匹配拽进 VS Code 参数态"这种误判；
> 反过来，参数态里也不做任何打分（列表锁死一条，输入全归参数）。

**3. 使用频率** —— 每次真正启动（webhook 也算一次）记录一条，写进脚本目录的 `usage.json`：

```json
{ "notepad": { "n": 12, "t": 1793364792, "args": ["a.txt", "b.txt"] } }
```

| 字段 | 含义 |
|---|---|
| `n` | 启动次数 |
| `t` | 上次使用时间（Unix 秒） |
| `args` | 最近 5 次参数原文（参数态 `↑` / `→` 取的就是它） |

- **有关键词时**：命中分 × (1 + 加成)，加成上限 **8%**。这个上限是算过的：
  档位间隔最小也有 9 分（92 与 100 之间），8% 只够在同一档里排序，翻不过更高一档。
- **没有关键词时**：按次数降序，次数相同的保持配置顺序；用过的条目右侧显示 `×N`。
- 加成带时间衰减（约两周减半），半年前的热门不会一直霸榜。
- 写盘是「先写 `usage.json.tmp` 再改名」，断电不会留下半截 JSON；文件坏了就按空记录启动，不会白屏。

> 为什么写文件而不是只用 localStorage：WebView2 的 profile 在 `.webview2\` 里，
> 清缓存、换机器就没了；写成脚本旁边的 JSON 能跟 `config.json` 一起备份，也能直接看和改。
> 旧版本单独存在 localStorage 的 `ql.args` 会在首次启动时自动搬进 `usage.json`。

### 运行时参数（app / cmd / ahk / webhook）

参数不用写死在配置里：**选中某一条，敲空格，后面输入的就是本次运行的参数。**

```
vs code src/app.js           → Code.exe "src/app.js"
查 IP 归属地 8.8.8.8          → GET http://ip-api.com/json/8.8.8.8?lang=zh-CN
```

![参数态](docs/screenshot-args.png)

进参数态有两条路，**互不干扰**：

| 入口 | 条件 |
|---|---|
| **`↑` `↓` 选好某条 → `空格`** | 这条接受参数即可（`app` / `cmd` / `ahk` 默认可以，`webhook` 要声明 `params`，`folder` / `url` 不行）。**推荐这条路**：列表里第几条都能直接填参数，不用先把名字打完 |
| **输入框里打「名字 + 空格」** | 剥掉 `>` / `@分组` 前缀后串里要有空格；空格前那截要**唯一确定**一个条目（名字 / ID / 关键词完全相等，或落在**词边界**上的唯一前缀，`vs ` 能命中 `VS Code`，`查看` 不能命中 `查看本机 IP`）；类型同样要接受参数 |

空格本身还兼着「多词搜索的分隔符」（`查看 ip` 要能命中「查看本机 IP」），所以两条路的
消歧靠一个很轻的规则：**选择是不是你自己挪过去的**。

- 按过 `↑` `↓` → 空格按"给这一行填参数"解释；
- 一直在打字、或刚用 `Tab` 切过范围 → 空格还是普通字符，多词搜索一个字的语义都不变；
- 一打字这个标记立刻清掉，参数态里按空格当然也还是空格；
- 输入法正在组字时（`e.isComposing`）整组按键都不抢，空格是在跟候选词打交道。

参数还有一种更省事的填法：**把文件从资源管理器直接拖进窗口**。它就是"替你把路径打进去"——
已经在参数态就补到末尾，没在参数态就先为高亮那条进参数态；含空格自动补引号，和手打完全一样。
（背后的机制和坑见踩坑 51。）

| 键 | 参数态下 |
|---|---|
| `Enter` | 参数为空 = 按原样运行；非空 = 带参数运行 |
| `↑` `↓` | 参数为空时调历史（每条目最近 5 次，记在 `usage.json`） |
| `→` | 用历史补全当前前缀：光标在末尾、且已有内容时生效（`8.8` → `8.8.8.8`） |
| `Tab` | 像路径就补目录（`C:\Win` → `C:\Windows\`）；不像路径时退化为补一个分隔空格 |
| `Backspace`（删空后再按） | 退出参数态，回到条目名 |
| `Esc` / 胶囊上的 `×` | 退出参数态，回到条目名（参数留在历史里，按 `↑` 能取回） |

#### 补全的判定细节

- **`→` 补历史**：拿当前整段输入当前缀，在历史里找最近一条以它开头的，替换整段。
  没有匹配就让 `→` 保持原生行为（移动光标），不会把输入搞乱。
- **`Tab` 补目录**：判定「像路径」的条件是 —— 这一段里含有 `\` 或 `/`、或以盘符开头、
  或是单独的 `.` / `..`；或者这个参数在 `params` 里显式声明了 `type: "path"`。
  - 单个候选 → 直接补全，目录末尾自动加 `\`
  - 多个候选 → 先补公共前缀，再按一次 Tab 把候选列出来（目录在上、文件在后，各限 80 / 40 条）
  - 没有候选 → 当作分隔空格，和以前一样
- 相对路径按条目的 `workdir` 展开（没写就是脚本目录）；绝对路径和 UNC 路径原样用。
- 读目录由 AHK 完成（页面没有文件系统权限），请求带 `reqId`；**回来时如果输入已经变了，
  结果直接丢弃**，不会出现"补到一半把用户新打的字覆盖掉"。

- 参数含空格用引号：`记事本 "D:\my note.txt"`
- `app` / `ahk`：每个参数单独加引号后追加，配置里的 `args` 固定参数排在前面
- `cmd`：参数**按原文追加**，引号、`>` 重定向都交给 cmd 自己解析
- 参数态下面板实时预览最终命令行 / 请求地址，拼错了当场能看出来

#### 模板变量 `{{x}}`：让参数落到指定位置

「追加到末尾」有时不够用 —— `echo in cmd && echo {{cmdline}}` 里的变量在**中间**，
靠追加只能拼到后面去。所以声明了 `params` 的条目，`target` / `args` 里可以写 `{{变量名}}`。

```json
{
  "id": "cmd-echo", "name": "带参数的 cmd", "type": "cmd",
  "target": "echo in cmd && echo {{msg}}",
  "params": [{ "name": "msg", "label": "要说的话", "default": "hi" }]
}
```

```
ql run cmd-echo --args "你好"   →  echo in cmd && echo 你好
```

**四条边界**（这四条是设计口径，不是实现细节）：

| # | 规则 | 为什么 |
|---|---|---|
| 1 | **只有声明了 `params` 的条目才替换**；没声明就整条不替换，`{{x}}` 原样直传（内置变量 `{{@config}}` 除外，见下） | 老配置一个字节都不变；`{{ }}` 也可能是给别的工具用的字面量（mustache、Jinja2、PowerShell） |
| 2 | **被模板用掉的参数不再追加到末尾**；没用到的照旧按声明顺序追加 | 否则 `msg` 会既出现在你指定的位置、又在尾巴上再出现一次 |
| 3 | **引用了没声明的变量 → 拒绝执行**，不静默替换成空串 | 拼错一个字母就静默跑出个歪结果，比直接报错难查一百倍 |
| 4 | **`{{{{` 输出字面 `{{`，`}}}}` 输出字面 `}}`** | 给"参数本身就是模板语法"留逃生口，JSON 里也不用跟反斜杠搏斗 |

生效字段：`target` / `args` / `query` / `headers` / `body` / `savePath` / `fileName` / `multipart`。
`query` 的键不参与（只替换值）。

`workdir` **不在里面**，这是有意的：它在载入配置时就按"相对脚本目录"展开成绝对路径了，
再套模板会得到 `D:\app\C:\work` 这种四不像。要在别的目录跑，把目录写进 `cmd` 的
命令里（`cd /d "{{dir}}" && ...`），或者用 `app` 类型指向一个自己会切目录的脚本。

几个配套细节：

- **变量名区分大小写**，但写错大小写（`{{CmdLine}}` vs `cmdline`）会提示「是不是想写 cmdline」；
  单纯拼错（`{{cmdlien}}`）不猜，免得指到另一个变量上去，错误消息里会列出变量名。
- **`app` / `ahk` 的 `args` 里，独占一个位置的变量会自动补引号**：`args: "{{file}}"` 填
  `C:\my dir\a.txt` → `"C:\my dir\a.txt"`。嵌在别的字符里的不动（`--dir={{d}}`、`"-f {{d}}"` 保持原样）。
  **`cmd` 不补** —— `echo` 会把引号一起打印出来。
- **必填校验只管模板真的用到的变量**：`app` / `cmd` / `ahk` 以前不校验必填（参数只是追加，
  缺了也能跑），现在只拦「模板点名了、但没给值」的那些；`webhook` / `download` 照旧全查。
- **没声明 `params` 却写了 `{{x}}` 只警告不拦**（重载配置时的提示会带上条数）—— 因为分不清
  你是忘了写 `params`，还是它本来就该是字面量。
- 面板参数态的第二行会直接告诉你「这些变量会被替换进 target / args：`{{msg}}`」。

#### 内置变量 `{{@config}}`：把整份配置发出去

配合云端接口做备份、差分合并时，最省事的做法是**把 config.json 全文当成请求体的一部分**。
`{{@config}}` 就是这个：

```json
{
  "id": "backup", "name": "备份配置", "type": "webhook",
  "target": "https://example.com/api/ql/snapshot", "method": "POST",
  "body": { "device": "办公机", "snapshot": "{{@config}}" }
}
```

三种形态，按**放在哪里**挑：

| 写法 | 出来的是什么 | 用在哪 |
|---|---|---|
| `{{@config}}` | **JSON 字符串内容**：引号、反斜杠、换行都已转义 | 字符串 body（手写的 `"{\"c\":\"{{@config}}\"}"`） |
| `{{@config.raw}}` | 原文，多行原样 | 对象 body、`text/plain` 请求体、要按字节比对的地方 |
| `{{@config.b64}}` | UTF-8 → Base64，**单行纯 ASCII** | 请求头（`X-Config: {{@config.b64}}`） |

`{{@config.json}}` 是第一种的别名，写全一点更好读。

不带修饰的 `{{@config}}` 会**按 body 的形态自己选**：

- `"body"` 是**对象**（`{"snapshot": "{{@config}}"`）→ 给原文。因为这个 body 最后还要过一遍
  `JSON.stringify`，它会把 `"` 和换行正确转义一次；这里再抢先转义就成了**双重转义**，
  远端 `JSON.parse` 出来是一串带反斜杠的文本。
- `"body"` 是**字符串**（自己手写 JSON）→ 给转义形。原样发出去，必须已经是合法 JSON。

几条要知道的：

- **不需要声明 `params`**。它是"环境"不是"参数"，不该逼着你为了备份凭空加一条用不上的声明。
  （没声明 `params` 的条目本来整条不替换，内置变量是唯一的例外；配置里一个 `{{@` 都没有时，
  整条仍然一个字节都不动。）
- **它不会被二次展开**。config 全文是一次性塞进去的，里面就算有 `{{x}}` 也不会再被当模板跑一遍。
- **全文外发**：包里有什么就发什么，包括你自己的接口地址、token、路径。目标地址要可信。
- **请求头只能用 `.b64`**：头值不能带换行，大配置还可能撞上服务端的头长度上限（常见 8 KB），
  大配置走 body。
- **别用在 `multipart` 字段里**：那一路不走 HdrExpand，哨兵字符会留在内容里；而且原文的换行
  会破坏 boundary。要用就给 `.b64`。
- 拼错（`{{@confg}}` / `{{@config.txt}}` / `{{@config:json}}`）会在执行前报错拦下来，
  不会把一段占位符原样发给服务端。

> 有个不显眼的坑：config.json 里写 `"Authorization": "Bearer {{#hmac:demo:{ts}}"` 是常事，
> 而 AHK 在发送前会对**整个 body** 跑一遍 `HdrExpand` —— 直接把原文塞进去，备份里那一行
> 会被当场换成签名和时间戳。所以内置变量注入时会把 `{{#` 换成「哨兵 + `{#`」躲开正则，
> AHK 收尾再把哨兵还原成 `{`，字节级复原（用的就是 `{{#file:…}}` 那套哨兵）。

> 为什么不做更复杂的东西（`{{a || b}}`、默认值表达式、条件块）：一旦有了条件，
> 就得分清"配置语言"和"命令行原文"的界限，这层一破，配置就很难一眼看懂。
> 真要复杂逻辑，写个脚本条目（`ahk` / `app` 指向 `.cmd` / `.ps1`）自己处理更干净。

> 为什么不做二次弹窗：弹窗要经过"选中 → 确认 → 输入 → 再确认"，焦点跳两次；
> 空格分界只在原有路径上多按一个键，焦点始终不离开搜索框。

#### 内置变量 `{{#machine}}` / `{{@fp}}`：两套设备指纹

需要「这台机器是谁」的时候（设备登记、许可绑定、日志里标机器、给云端做设备去重），
有这两套。它们不是同一个算法，语法上的 `#` 和 `@` 正好说明差别：

| 变量 | 谁算的 | 出来什么 | 用在哪 |
|---|---|---|---|
| `{{#machine}}` | AHK（WMI 读主板 + 系统盘） | `MC1-1a2b3c4d-…`（32 hex / 128 bit） | 本机采集；浏览器碰不到硬件 |
| `{{#machine:short}}` | 同上 | 前两段（21 字符） | 手抄 / 电话报读 |
| `{{@fp}}` | 页面 JS（`ui/fingerprint.js`） | `FP1-1a2b3c4d-…` | 要拿到**别的网页应用**里校验 |
| `{{@fp.short}}` | 同上 | 前两段 | 放请求头 / URL |
| `{{@fp.bound}}` | 页面 JS + AHK 的本机盐 | `FPB1-…` | 只在本机可复算的强绑定版 |
| `{{@fp.parts}}` | 同上 | `v=1\|os=Win32\|cores=16\|…` | 排查 / 服务端做差分 |

```json
{ "id": "device-register", "type": "webhook", "method": "POST",
  "target": "https://api.example.com/device/register",
  "body": { "machine": "{{#machine}}", "fp": "{{@fp}}", "fp_bound": "{{@fp.bound}}" } }
```

**`{{#machine}}` 为什么是 `#` 不是 `@`**：页面侧的模板替换是**同步**的，而 WMI 只有 AHK
能碰。做成 `{{@machine}}` 就得先把结果注入页面（多一条泄露路径 + 启动时序依赖），要么
页面发消息来问（异步，赶不上）。放在 `#` 这一层不用任何折中 —— 它和 `{{#ts}}` 一样，
在**发送前**由 AHK 展开，所以请求头里也能用（`X-Device: {{#machine}}`），
还能嵌进签名（`{{#hmac:demo:{machine}}}`，单花括号是那套的嵌套写法）。

**算法**：`SHA256("MC1|<编译期盐>|<主板序列号>|<盘标识>|<来源>")`，取前 32 hex。
编译期盐写在 `launcher.ahk` 里，编译成 exe 后不在明文。

**降级链**：

| 级 | 来源 | 什么时候不用它 |
|---|---|---|
| 1 | `Win32_DiskDrive.SerialNumber` | 空 / 全 0 / NVMe 占位值 / OEM 常见占位串 |
| 2 | 同盘的 `PNPDeviceID` 实例段 | 取不到 |
| 3 | 系统卷序列号（`GetVolumeInformation`） | 取不到 |
| 4 | `MachineGuid` | 取不到（连主板都读不到时） |

> **这是实测踩出来的**：本机系统盘是 NVMe，`Win32_DiskDrive.SerialNumber` 返回的是
> `0100_0000_0000_0000.` —— 很多 NVMe 控制器根本不吐真实序列号。直接拿它哈希，等于往
> 哈希里塞了个常量，"主板 + 硬盘"会退化成"只看主板"（同批采购的机器就撞了）。所以每一级
> 都先过一遍「这是不是垃圾值」，判不了就往下走。第 2 级选 PNP 而不是卷序列号，是因为
> **格式化会变卷序列号、而 PNP 实例路径不变**（重装系统也不变），日常里格式化比重装常见。

结果缓存在 `machine.ini`（同目录，跟着 config.json 一起备份迁移；**不存原始序列号**）：

```bat
runtime\AutoHotkey64.exe launcher.ahk --machine
:: {"ok":1,"code":"MC1-…","source":"disk-pnp","ms":2,"file":"…"}

:: 换主板 / 换系统盘之后重算（salt 不动，所以 {{@fp.bound}} 不会跟着变）
runtime\AutoHotkey64.exe launcher.ahk --machine-refresh
```

命中缓存约 1 ms，未命中约 70 ms（WMI 冷启动 16 + 主板 16 + 盘关联 31），所以不做启动预热。

**第二套为什么能在 Edge 升级后不变**：信号集是**白名单**，只收跟操作系统 / 硬件 / 区域
设置有关的那几项。`userAgent`、`userAgentData.brands`、`canvas`、`WebGL`、`AudioContext`、
字体枚举、`devicePixelRatio`、`availWidth/Height` **一个都不采** —— 前两类带版本号
（每次升级必变），后几类随图形栈、驱动、缩放比例漂移（这正是各种开源指纹库"升级就认不出
设备"的来源）。实际采的是：

```
platform / hardwareConcurrency / deviceMemory / screen 宽高 / colorDepth
languages / 时区 / maxTouchPoints / userAgentData.platform（只取平台名，不取 brands）
```

代价是区分度不如 canvas/WebGL 那类方案（同型号办公机可能撞），收益是**升级不漂** ——
反作弊本来就不是这里的目标。单测里有一条把这个口径钉死：UA 从 Edge 130 换成 132、
brands 一起换，指纹必须一模一样；反过来，改分辨率 / 核数 / 时区 / 语言必须变。

**`{{@fp.bound}}` 是唯一带秘密的那一半**：AHK 首次运行生成 16 字节随机盐，存进
`machine.ini`，经 `__BOOTSTRAP__.finger` 注入页面，`bound = SHA256(fp + 盐)`。
盐不在 JS 里，所以别人抄走 `fingerprint.js` 也算不出这台机器的 bound 值。
**纯浏览器打开 `ui/index.html` 时没有盐，`bound` 就等于 `fp`** —— 那一刻它只是普通指纹，
别当绑定凭据用。

**要拿到别的网页应用里校验**：把 `ui/fingerprint.js` 抠出来直接 `<script src>` 引，
调 `QLFinger.describe().fp`。同一台机器、同一浏览器引擎族，算出来的值和 QuickLaunch 里
一致 —— **WebView2 内核和系统 Edge 版本不同也不影响**，因为信号里根本没有版本号。
`crypto.subtle` 这边用不了（`file://` 不是 secure context，而且它是异步的，塞不进同步的
模板替换），所以文件里带了一份同步 SHA-256，已用标准向量自测。

几条边界：

- **`{{@fp}}` 不是秘密**。要能被任意纯 JS 重算，算法就必须在 JS 里 —— 这是「可校验」和
  「保护算法」的固有矛盾，这里按「可校验」优先；真正藏住的只有 `bound` 的盐。
- **会变的操作**：改分辨率、改时区、改语言、换硬件、换浏览器内核族（Firefox / Safari 缺
  `deviceMemory`，值会不同）。**改缩放、挪任务栏不会变**（那两项没采）。
- **机器码会变**：换主板、换系统盘、换 M.2 插槽；降级到第 3 / 4 级时，格式化系统盘、
  重装系统也会变。
- **两套都含硬件特征**，写进 `config.json` 就是会发给远端 —— 目标地址要可信。

### webhook 类型

请求缺省由 AHK 侧用 `WinHttp.WinHttpRequest.5.1` 发出（不是页面 `fetch` —— `file://` 页面直连外部 API 会被 CORS 拦），
在**独立子进程**里执行，所以请求期间窗口照样能拖、能按 Esc。
条目上写了 `bindIp`（绑定源 IP）或 `resolve`（域名解析指向，等价 `curl --resolve`）时 —— 这两件事 WinHttp 都做不到 ——
**这一条**改由同一个子进程用 libcurl 通道发出（见下方「绑定源 IP」与「域名解析指向」），
其余条目照旧走 WinHttp；两个字段都不写就完全不依赖 `libcurl-x64.dll`。

那个子进程就是主程序自己，带一个内部参数 `--webhook <spec.ini>` 启动：
脚本版是 `AutoHotkey64.exe launcher.ahk --webhook …`，编译版是 `QuickLaunch.exe --webhook …`。
它不建窗口、不抢单实例锁、不读 `config.json`，发完请求写好结果就退出。

| 字段 | 默认 | 说明 |
|---|---|---|
| `target` | — | 请求地址，必填 |
| `method` | `GET` | `GET` / `POST` / `PUT` / `PATCH` / `DELETE` / `HEAD` |
| `query` | — | 对象 `{"a":"1"}` 或数组 `["a=1"]`，自动 URL 编码后拼到地址上 |
| `headers` | — | 对象 `{"X-Token":"abc"}` 或数组 `["Name: Value"]` |
| `body` | — | 字符串原样发；写对象/数组会自动 `JSON.stringify`。`GET`/`HEAD` 时忽略 |
| `multipart` | — | 上传本地文件（等价 `curl -F`），见下方「[上传本地文件](#上传本地文件multipart)」。有它就整个走 multipart，`body` 不参与 |
| `timeout` | `15` | 秒，上限 120 |
| `bindIp` | — | 绑定源 IP（类似 `curl --interface`）。留空/不写：走 WinHttp；写了：这条请求改走 libcurl 通道，见下方「绑定源 IP」 |
| `resolve` | — | 域名解析指向（类似 `curl --resolve`）：把目标主机名固定解析到指定 IP，Host 头 / TLS 证书仍按原主机名。留空走 WinHttp，写了切 libcurl 通道，见下方「域名解析指向」 |
| `jsonPath` | — | 从响应 JSON 里取值，如 `data.items[0].name`；取到就只显示这个值，按钮可切回「完整响应」 |
| `group` | — | 归到哪个分组 |
| `params` | — | 模板变量声明；有了它这个条目才能带运行时参数 |

带请求体又没指定 `Content-Type` 时，默认加 `application/json; charset=utf-8`。

#### 绑定源 IP（`bindIp`）与 libcurl 通道

`WinHttpRequest` 没有绑定源地址/网卡的接口（选项表里都没有），所以 `bindIp` 或 `resolve` 非空的请求改走
**官方 libcurl DLL**（`lib\libcurl-x64.dll`，8.24.0 x64），用 AHK 的 `DllCall` 直接调用，
**不派生 `curl.exe` 子进程**（不会多一个可能被安全软件拦的进程）。`webhook` 和 `download` 都支持。

| 写法 | 结果 |
|---|---|
| 不写 / `""` / 全空白 | 原样走 WinHttp（行为一字不变，**不需要** DLL） |
| `"192.168.1.3"`（本机某块网卡的 IP） | 这条请求的源地址固定为它，走 libcurl 通道 |
| 不是本机地址 / 写错 | 不发出去，报 `绑定源 IP 失败：192.168.1.3 不是本机可用地址（curl 45）` |

- Windows 上的 libcurl **只认 IP 字面量**（IPv4 / IPv6 都行），不认 `eth0` 这类网卡名；
- 只影响写了 `bindIp` / `resolve` 的那一条，其它 webhook/download 条目照旧 WinHttp；把 DLL 删掉只让这些条目报
  「缺少 libcurl 库」，其余功能不受影响；
- 两条通道对外行为对齐：同一个默认 UA、同样的请求头/请求体、超时、最多 10 次重定向、
  信任 Windows 系统证书库、`download` 只认 2xx 且 `Content-Disposition` 文件名同样生效；
- **不继承系统代理**：WinHttp 走 IE/系统级代理设置，而 libcurl 通道**不读**它，只认环境变量
  `http_proxy` / `https_proxy` / `all_proxy` / `no_proxy`（Windows 上变量名不区分大小写）。
  需要代理就给启动环境设这些变量（或在系统环境变量里设好后重启启动器），不设就是直连；
- 超时口径略有差别：WinHttp 的 `timeout` 是各阶段分别计时，curl 通道是**整次传输**的总时长上限
  （连接 + 接收都算），慢速大文件贴着 `timeout` 时记得调大；
- DLL 来源与许可：curl 官方 Windows 包（curl.se/windows，8.24.0_5 win64-mingw）里的 `bin/libcurl-x64.dll`，
  许可文本放在 `lib/curl-licenses/`（libcurl 本体 + brotli/libpsl/LibreSSL/libssh2/nghttp2/nghttp3/ngtcp2/zlib-ng/zstd）。
  只提供 x64 版；升级 DLL 时代码里的 `CURLOPT_*` 数值要按新 `curl.h` 复核（`launcher.ahk` 注释里标了）；

#### 域名解析指向（`resolve`，等价 `curl --resolve`）

把某个主机名（+端口）固定解析到指定 IP，但请求的 `Host` 头、HTTPS 的 SNI 与证书校验仍按**原主机名**走 ——
和 `curl --resolve host:port:ip` 一个效果。常用于：域名还没解析就测新服务器、把线上域名临时指到测试机、
内网域名没有 DNS 记录。**只对写了 `resolve` 的这条请求生效**，不碰系统 hosts，也不改其它条目。

三种写法都认（归一成 `host:port:地址`）：

| 写法 | 例子 |
|---|---|
| 对象（最简，端口按 `target` 协议补 80 / 443） | `"resolve": { "api.example.com": "192.168.1.50" }` |
| 对象带端口 | `"resolve": { "api.example.com:8443": "10.0.0.5" }` |
| 数组（curl 风格，可多条） | `"resolve": ["api.example.com:443:192.168.1.50", "login.example.com:443:192.168.1.51"]` |
| 单条字符串 | `"resolve": "api.example.com:443:192.168.1.50"` |

- 地址只接受 **IPv4 / IPv6 字面量**（IPv6 写 `::1` 或 `[::1]`，内部统一补方括号）；`localhost` 这类主机名不行；
- 端口省略时按 `target` 的协议补（https→443，http→80）；`target` 不是 http(s) 又没写端口会报错；
- **必须有一条匹配目标主机的 `host:port`**：libcurl 对匹配不上的条目是静默忽略的，这里直接拦下报
  `resolve 里没有匹配目标主机的条目：host:port（需要写成 host:port:地址）`，免得以为绑了映射其实还在走 DNS；
  多写的其它条目会保留（可以给重定向后的主机用）；
- 写错 IP / 端口 / 格式在载入配置时就被拦下（`resolve 条目不对：…`），不会发出去；
- `resolve` 与 `bindIp` 可同时写（同一个请求里即 `CURLOPT_RESOLVE` + `CURLOPT_INTERFACE`）；
- 走 libcurl 通道的代理 / 超时 / DLL 规则与 `bindIp` 相同：**不继承系统代理**，只认 `http_proxy` 等环境变量。
  注意环境里设了代理时，映射到内网的域名也可能被代理接管（除非配 `no_proxy`）——本地调试先清代理变量，
  或把目标加进 `no_proxy`。

#### 模板变量

`{{name}}` 会被参数态里填的值替换（规则见上面「[模板变量 `{{x}}`](#模板变量-x让参数落到指定位置)」一节，
对 `webhook` 和 `app` / `cmd` / `ahk` 完全一致）：

```json
{
  "id": "http-geo",
  "name": "查 IP 归属地",
  "type": "webhook",
  "target": "http://ip-api.com/json/{{ip}}",
  "query": { "lang": "{{lang}}" },
  "params": [
    { "name": "ip",   "label": "目标 IP", "placeholder": "留空查本机", "optional": true },
    { "name": "lang", "label": "语言",    "default": "zh-CN", "optional": true }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `name` | 变量名，对应 `{{name}}` |
| `label` | 参数面板里显示的中文说明 |
| `default` | 没填时用的值 |
| `placeholder` | 没填时参数行里的灰字提示 |
| `optional` | 允许留空；留空时 `query` 里这个键会被整个去掉（不会拼出 `?lang=`） |
| `type` | 可选。写 `path` / `dir` / `file` 时，这个参数按 Tab 一定走目录补全（webhook 参数也能用） |

- 按声明顺序**位置填**：`查 IP 归属地 8.8.8.8 en`
- 也可以**命名填**：`查 IP 归属地 lang=en`（含 `=` 即视为命名），用来跳过前面的变量
- 必填项没填 → 不发请求，预览行变红并说明缺哪个
- `ip` 留空时 `target` 变成 `http://ip-api.com/json/` —— 这正是 ip-api「查本机」的语义

#### 发送前展开的动态值（`{{#ts}}` / `{{#env:…}}` / `{{#file:…}}` / `{{#hmac:…}}`）

上面的 `{{name}}` 是「你自己填进去的值」。还有一类值**每次请求都不一样**，而且**不该写在 config.json 里**
（比如签名密钥）—— 这类由 AHK 在发送前展开。写法是 `{{#函数名:参数}}`，那个 `#` 是关键。

**适用面**只有 `headers` 和 `body`（`{{#file:…}}` 的路径本身也在其中 —— 它可以先引用参数，
写成 `{{#file:{{p}}}}`）。`target` / `query` **不展开**：`target` 里会原样拼进地址（`#` 还是 URL
的片段分隔符，后面半截等于丢掉），`query` 里会被百分号编码成 `%7B%7B%23ts%7D%7D`；`multipart`
的字段值同样不展开（见下方「上传本地文件」）。这三处写了，都只是把字面量发给服务端。
`download` 只有 `headers`（它不发请求体），那一层走的是同一套展开。

| 写法 | 结果 |
|---|---|
| `{{#ts}}` | Unix 秒（10 位） |
| `{{#tsms}}` | Unix 毫秒（13 位） |
| `{{#date}}` | 本地日期 `2026-11-22` |
| `{{#date:yyyyMMdd-HHmmss}}` | 本地时间，格式自定义（token 见下） |
| `{{#time}}` | 本地时间 `15:25:32` |
| `{{#utc}}` | ISO 8601 UTC `2026-11-22T07:25:32Z` |
| `{{#utc:yyyy-MM-dd}}` | UTC 的任意格式 |
| `{{#uuid}}` | UUID v4 |
| `{{#nonce:16}}` | 16 位随机小写字母数字（默认 16，上限 128） |
| `{{#env:NAME}}` | 环境变量 `NAME` 的值（取不到就报错，不会给空串） |
| `{{#file:路径}}` | 读本地文本文件，**默认裁掉尾部换行**；二进制文件会报错拒发 |
| `{{#file-raw:路径}}` | 同上，但保留原样的尾部换行 |
| `{{#filebase64:路径}}` | 按字节读（二进制也安全），编码成 Base64 字符串 |
| `{{#filehash:sha256:路径}}` | 文件字节的摘要，十六进制；算法支持 `md5` / `sha1` / `sha256` / `sha384` / `sha512` |
| `{{#md5:文本}}` | MD5，十六进制小写 |
| `{{#sha1:文本}}` | SHA-1，十六进制小写 |
| `{{#sha256:文本}}` | SHA-256，十六进制小写 |
| `{{#sha384:文本}}` | SHA-384，十六进制小写 |
| `{{#sha512:文本}}` | SHA-512，十六进制小写 |
| `{{#base64:文本}}` | 文本按 UTF-8 编码后的 Base64（不带换行、带 `=` 补位） |
| `{{#base64url:文本}}` | base64url：`+`→`-`、`/`→`_`、去掉 `=` |
| `{{#hmac:密钥名:待签内容}}` | HMAC-SHA256，十六进制小写；密钥取自 `launcher.ahk` 的 `SIG_KEYS` |
| `{{#hmac-md5:密钥名:内容}}` | 同上，换算法。另有 `hmac-sha1` / `hmac-sha256` / `hmac-sha384` / `hmac-sha512` |
| `{{#machine}}` | 本机机器码 `MC1-…`（32 hex）。读 WMI，首次约 70 ms、之后走缓存；详见「设备指纹」 |
| `{{#machine:short}}` | 同上，只留前两段（21 字符） |

这批算法全部走 **Windows 自带实现**，没有第三方 DLL、没有外部 exe：摘要和 HMAC 用 `bcrypt`，
Base64 用 `crypt32` 的 `CryptBinaryToStringW`。所以编译成 exe 之后一样能用，不用额外打包什么。

日期时间那三个（`{{#date}}` / `{{#time}}` / `{{#utc}}`）的格式串用固定 token，**大小写有意义**：

| token | 含义 | 例 |
|---|---|---|
| `yyyy` / `yy` | 四位 / 两位年 | 2026 / 26 |
| `MM` / `M` | 月，补零 / 不补 | 11 / 11 |
| `MMM` / `MMMM` | 月份简称 / 全称 | 11月 / 十一月 |
| `dd` / `d` | 日，补零 / 不补 | 05 / 5 |
| `ddd` / `dddd` | 星期简称 / 全称 | 周日 / 星期日 |
| `HH` / `H` | 24 小时制，补零 / 不补 | 09 / 9 |
| `hh` / `h` | 12 小时制，补零 / 不补 | 09 / 9 |
| `mm` / `m` | 分，补零 / 不补 | 05 / 5 |
| `ss` / `s` | 秒，补零 / 不补 | 07 / 7 |
| `SSS` | 毫秒，三位 | 042 |
| `tt` / `t` | 上午/下午、A/P | 下午 / 下 |
| `X` / `x` | Unix 秒 / 毫秒 | 1795332617 |
| 其它字符 | 原样输出（`年` `-` `:` `/` 都是） | — |

`M` 是月、`m` 是分；`H` 是 24 小时制、`h` 是 12 小时制 —— 与 .NET / Java 的约定一致。
格式里要出现 token 字母本身（ISO 8601 的 `T`、`Z`，或者单词 `at`），**用单引号包住**：
`{{#date:yyyy-MM-dd'T'HH:mm:ss}}`。

`{{#date}}` 缺省 `yyyy-MM-dd`，`{{#time}}` 缺省 `HH:mm:ss`，`{{#utc}}` 缺省
`yyyy-MM-ddTHH:mm:ss'Z'`（标准 ISO 8601）。三个名字共用一套实现，区别只在于缺省格式
和时区，所以 `{{#time:yyyyMMdd}}` 一样能用。

`MMM` / `MMMM` / `ddd` / `dddd` / `tt` / `t` 是**本地化**名称，随系统语言变；
数值 token 不会。时间取本机时区，不输出 `+08:00` 这种偏移量 —— 要标准 UTC 就写 `{{#utc}}`。

摘要 / Base64 / HMAC 这几个"吃文本"的函数，参数里也可以引用**单花括号**动态值，
里层先展开、外层拿结果去算：

```json
"headers": [
  "X-Timestamp: {{#ts}}",
  "X-Date: {{#date:yyyyMMdd}}",
  "X-Nonce: {{#nonce:16}}",
  "X-Signature: {{#hmac:demo:{ts}}}",
  "X-Trace: {{#uuid}}",
  "X-Client: {{#env:COMPUTERNAME}}",
  "X-Auth: Basic {{#base64:demo-user:demo-pass}}"
]
```

`X-Client` 用的是机器名（每台机器不同、又总是在），`X-Auth` 是 Basic 认证头最常见的拼法。
想签「时间戳 + 路径」，`{{#hmac:demo:GET/api/v1{ts}}}` 这种写法就够了。

密钥只写在 `launcher.ahk` 顶部：

```ahk
global SIG_KEYS := Map(
    'demo', 'ql-demo-2026-secret'
)
```

于是 config.json 里只有**名字**，明文密钥不落配置文件；编译成 exe 之后连 `SIG_KEYS` 都看不到
（见「[九、编译成 exe](#九编译成-exe可选)」）。

**为什么要有 `#`**（这条是踩出来的）：一开始写成 `{{ts}}`，它和前端的参数变量长得一模一样 ——
条目一旦声明了 `params`，前端就会报「`{{ts}}` 没有在 params 里声明」直接拒绝执行；
就算不报错也会被替换成空串。`#` 不在变量名的字符类 `[\w.-]` 里，前端从头到尾不认它，
原样交给 AHK 就行，不需要任何特殊处理。

同理，嵌套也不能写成 `{{#hmac:demo:{{#ts}}}}` —— 内层收尾紧跟外层收尾会凑出 `}}}}`，
那是前端「输出字面 `}}`」的逃生口（见「模板变量」一节），会被吃成 `}}`，签名占位符少两个括号、
整条失效。单花括号两头都不碰，所以用它。

八条行为约定：

- **认不出来的一律原样保留**：`{{#foo:bar}}`、`{{#TS}}`（大小写敏感）、`{{#sha3:abc}}`（没这个算法）
  都会一字不改地发出去，老配置里真写了这种字面量不会被误伤；
- **密钥名写错就拒发**：`{{#hmac:nope:abc}}` → 面板直接报「未知的签名密钥名」，不会带着错签名发出去；
  同理 `{{#hmac:名字}}`（少了待签内容）也报错；
- **环境变量取不到就拒发**：`{{#env:QL_TOKEN}}` 而 `QL_TOKEN` 没定义（或为空）时报错，
  不会悄悄发一个空 token —— 那样服务端只回 401，排查方向全错；
- **展开后带换行就拒发**：请求头一条一行，值里冒出 CR/LF 就等于凭空多一个请求头（请求头注入）。
  环境变量是最可能的来源，所以在写 `h.txt` 之前统一拦一道；
- **`body` 也展开，但不拦换行**：`body` 走 `HdrExpand()` 而不是 `HdrLine()` —— 多行 JSON 本来就是
  正常请求体，只有请求头才受「一行一条」的约束。展开失败（文件不存在、密钥名写错）一样整条拒发，
  面板会说明是「请求体展开失败」；
- **`target` / `query` / `multipart` 不展开**：写在那里的 `{{#ts}}` 会原样发出去（`query` 还会被
  百分号编码成 `%7B%7B%23ts%7D%7D`），那几处只认 `params` 的 `{{x}}`；
- 待签内容里**不能有字面 `{}`**，单花括号只认 `{ts}` `{tsms}` `{uuid}` `{nonce:N}` 这四种，
  其余原样保留。要签 JSON 就把 JSON 拼进 `body` 模板；
- 单花括号**不能再套 `hmac`**（防止自己签自己），但可以套两个不同的：`{ts}{nonce:8}`。

带请求体又没指定 `Content-Type` 时，默认加 `application/json; charset=utf-8`。

```json
{
  "id": "http-post",
  "name": "POST 回显测试",
  "type": "webhook",
  "group": "net",
  "target": "https://httpbin.org/anything",
  "method": "POST",
  "headers": { "X-Demo": "quicklaunch" },
  "body": { "hello": "world" },
  "timeout": 20,
  "jsonPath": "json.from"
}
```

结果面板会显示 **方法 / URL / 状态码 / 耗时**，JSON 响应画成一棵可以折叠的树：

| 想做的事 | 怎么做 |
|---|---|
| 折叠一整块 | 点行首的 `▾`；折叠后显示成 `{… 12 个字段}`，收起的子树不再占地方 |
| 全部展开 / 全部折叠 | 右上角「展开全部」「折叠全部」。折叠时**保留最外层**：连根一起收起来就只剩一行 `{ 57 个字段}`，那不是折叠，是把内容藏了 |
| 搜索 | 右上角放大镜或 `Ctrl+F`。`Enter` 下一个、`Shift+Enter` 上一个，命中会自动展开祖先节点 |
| 复制单个字段 | 鼠标移到那一行，点行尾的 `⧉`。字符串复制原文，对象/数组复制整段缩进好的 JSON |
| 复制当前视图 | 右上角「复制」 |
| 只看 `jsonPath` 取到的值 | 「只看结果 / 完整响应」切换（配了 `jsonPath` 才有） |

超过 60 行的响应当默认只展开前两层，其余折叠 —— 否则几万行一次铺满，什么也看不清。
超过 8000 行就不建树、退回纯文本（几万个 DOM 节点只会让面板卡住），并在元信息里说明原因。
非 JSON 响应按原文显示，不做 HTML 渲染。`jsonPath` 取不到值时会把原因写在正文里
（比如"数组下标越界""没有字段 xxx"）。

> 自带的三条示例（`http-ip` / `http-github` / `http-post`）分别演示「取值」「完整 JSON」「POST + 自定义头」，
> 需要能访问对应域名；不通可以换成内网接口或删掉。

请求失败时，面板不再只甩一行 COM 原始错误（`(0x80072EFE) … Source: WinHttp.WinHttpRequest`），
而是给**短标签 + 错误码**，正文里写清这是哪一层失败、怎么排查：

![请求失败时的面板](docs/screenshot-error.png)

#### 上传本地文件（multipart）

`{{#file:…}}` 把文件**内容**读进 body，本质还是「发一段字符串」。要真正**上传文件**
（服务端按 `multipart/form-data` 收，带文件名和 MIME），用 `multipart` 字段，等价 `curl -F`：

```json
{
  "id": "up-pic",
  "name": "传一张图",
  "type": "webhook",
  "target": "https://api.example.com/upload",
  "method": "POST",
  "multipart": {
    "fields": { "note": "来自 {{who}}", "tag": "nightly" },
    "files": [
      { "field": "photo", "path": "{{file}}" }
    ]
  },
  "params": [
    { "name": "file", "label": "要上传的图", "type": "path" },
    { "name": "who", "default": "老王" }
  ]
}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `multipart.fields` | — | 普通文本字段，写对象 `{"name": "值"}`。值支持 `{{参数}}`；`{{#ts}}` 这类动态值**不展开**，会原样发出去 |
| `multipart.files[].field` | `file` | 表单字段名（服务端用它找文件） |
| `multipart.files[].path` | — | 本地路径，必填。支持 `{{参数}}`、`file://`、`%TEMP%`、相对路径 |
| `multipart.files[].filename` | 磁盘上的文件名 | 上传后服务端看到的文件名 |
| `multipart.files[].type` | 按扩展名猜 | MIME；猜不到就用 `application/octet-stream` |

两种简写（只传文件时不用写 `files` 数组）：

```json
"multipart": { "field": "file", "path": "C:\\a.png" }
"multipart": [{ "field": "a", "path": "1.png" }, { "field": "b", "path": "2.png" }]
```

几个要留意的行为：

- **有 `multipart` 就整个走它，`body` 不参与**。两个都写不会报错，但 body 会被忽略。
- `multipart` 里的 `{{参数}}` 由前端替换，但 `{{#ts}}` 这类动态值**不展开**（只有 `headers` / `body`
  会走那套展开）。要在上传时带时间戳、摘要这类值，从外面用参数传进来。
- `Content-Type`（含 boundary）由程序自己拼。你自己在 `headers` 里写了就不覆盖。
- 单文件上限 **8MB**。上限写死不是偷懒：整个包在内存里拼，几十 MB 会卡住界面。
- 文件名里的引号和换行会被替换成 `'` 和空格 —— 不替换的话可以往包里插一段假头部。
- 按 `2xx` 之外的状态码不做特殊处理：上传失败时响应正文照常显示，方便看服务端说了什么。

> 想传「内容」而不是「文件」时用 `{{#file:…}}`；想传「文件」时用 `multipart`。
> 分不清就看服务端要什么：收 `application/json` 的要前者，收 `multipart/form-data` 的要后者。

### 回调：响应里带 `_ql_callback` 就执行本地动作

接口不光能"回数据"，还能"回动作"：在响应 JSON 的**根对象**上带一个 `_ql_callback`，
程序就按里面的 `actions` 去弹提示、跑条目。**没有这个键时一切照旧** —— 现有接口一个字都不用改。

```json
{
  "code": 0,
  "data": { "count": 3 },
  "_ql_callback": {
    "v": 1,
    "actions": [
      { "type": "run", "id": "open-backup-dir" },
      { "type": "msg", "level": "success", "title": "备份完成", "text": "已上传 3 个文件\n用时 1.8s" }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `v` | 协议版本，缺省按 `1`。写成 `2` 这类**更大的数会被整块忽略**（老程序不会被新协议带偏），并记一行日志 |
| `actions` | 动作数组，**按顺序执行**；默认最多 5 个，多的截断并记日志 |

两类动作：

| `type` | 字段 | 行为 |
|---|---|---|
| `msg` | `level`：`success` / `error`（也认 `ok` / `fail`）；`title`（默认 QuickLaunch）；`text`（必填，空则忽略）；`timeout`：秒，`0`/缺省 = 不自动关 | 弹出**置顶**提示框，可自动关闭。两套实现见下 |
| `run` | `id`：config.json 里的条目 id；可选 `args` / `params`（见下） | 等同于 `ql run <id> [参数]`：app / cmd / ahk / url / folder / **webhook** / download / jsonfile 都行 |

**提示框有两套，`callback.popup` 选**（缺省 `native`）：

| 值 | 实现 | 说明 |
|---|---|---|
| `"native"` | 系统消息框 + `Owner<主窗口>` | 缺省。系统样式、系统提示音、`Ctrl+C` 复制正文、按主窗口居中、按钮随系统语言。**模态**：不关掉就不放下一条。主窗口不在屏幕上时（`ShowOnStart=0` 的启动位在 -32000）自动改走 `custom`，否则框会跟着 owner 跑到屏幕外 |
| `"custom"` | 自绘窗口（`+AlwaysOnTop`） | 非模态、成功绿/失败红、正文超长屏上截断。眼下和 native 只差样式，留着是给将来：回调要返回带样式的文本 / 图片 / HTML 时 `MsgBox` 装不下 |

> **为什么裸 `MsgBox` 不行**：主窗口是 `AlwaysOnTop`，裸框是普通层窗口，实测落在主窗口
> 下面 8 层（z 10 vs 2）—— 有声音、看不见内容。所以要把主窗口当 owner 传进去
> （`"Owner" g.Hwnd`）：Windows 规定被拥有窗口永远在 owner 之上，owner 在置顶层，
> 框就被一起抬进置顶层（实测扩展样式 `0x10101 → 0x10109`，多出的 `0x8` 是
> `WS_EX_TOPMOST`，系统自己加的）。
>
> 早先文档写过"`MsgBox` 没有置顶选项"—— 那是错的：没有 `AlwaysOnTop` 选项（写进去报
> `Invalid option.`），但有 `Owner<hwnd>`，效果一样。`SystemModal` / `TaskModal` 在这个
> build 上同样不认。
>
> 自绘那套的提示音是自己补的（`MessageBeep`，与 `MessageBox` 同一声源）。任务栏闪烁
> 补不回来也不该补：那颗闪的是"框自己没拿到前台"的补偿，而主窗口是 `+ToolWindow`，
> 本来就没有任务栏按钮。

宽容写法（远端不必为配合我们写得多别扭）：`_ql_callback` 直接是数组 → 当作 `actions`；
直接是单个动作对象（带 `type`）→ 当作一个动作；`actions` 给成单个对象也认。
`msg` / `run` 还认 `popup` / `exec` 别名。

**错误响应同样能回调**：HTTP 4xx/5xx 在 WinHttp 里不算异常，正文照常拿得到。所以鉴权失败
可以用 400 带一条 `"level": "error"` 的提示，而不是让用户对着一个状态码猜。

```json
{ "error": "invalid signature",
  "_ql_callback": { "actions": [{ "type": "msg", "level": "error", "text": "签名校验失败，请检查密钥" }] } }
```

几条执行规则：

- 只看**根对象第一层**。`{"data":{"_ql_callback":…}}` 这种深层同名字段不触发 ——
  既是防撞（业务响应深处出现同名键不该动本地），也是防误伤（第三方接口返回一坨原文里
  恰好带这个串）。
- **先回执、再执行**：结果面板/命令行的回执照常先落地，回调的副作用在下一拍才开始。
  不这么做的话，模态消息框会把 `ql run x --wait` 堵到用户点确定为止。
- `run` 的忽略清单（**静默跳过，只记日志，绝不弹错误**）：id 不存在、条目被 `enabled:false`
  停用、条目还缺必填参数、模板变量写错、允许列表里没有它。
- 一条链上默认最多 5 跳（见下），一次响应最多 5 个动作，两个上限互相独立。

#### 运行时参数：`args` / `params`

`run` 和命令行一样能吃"这次运行才给的参数"，两种写法，可以一起用（`params` 覆盖同名的那份）：

```json
{ "type": "run", "id": "open-dir", "args": "{{body.data.path}}" }
{ "type": "run", "id": "upload",  "params": { "file": "{{body.data.path}}", "mode": "fast" } }
```

| 字段 | 说明 |
|---|---|
| `args` | 等价于你手打的那串（也认数组 `["a b", "c"]`，逐项一个参数）。值里有空格的会自动补引号，不会被拆成两个参数 |
| `params` | 按**参数名**给值，走条目自己的 `params` 声明。不经文本切分，所以值里有空格、标点都不会被拆坏 |

条目**没声明** `params` 时，`params` 里的值按顺序当文本参数用（日志会说一句）；
声明了但名字写错，那条值被忽略并记日志 —— 都不会静默消失。

> `args` 是文本形式，`splitQuoted` 没有"引号内转义"这回事：值本身带双引号/单引号时
> 没法保真地拼回去，这种情况用 `params`（按名字给值，根本不经过切分）。

模板变量写在 `args` / `params` 的值里，**动作执行前**用这次响应填：

| 写法 | 值 |
|---|---|
| `{{body.a.b}}` | 响应正文按 JSON 解析后按点号取值；数组用 `{{body.list[0]}}`，`.0` 也认 |
| `{{body}}` | 正文原文（可能已被 40 万字符截断） |
| `{{status}}` `{{ms}}` `{{error}}` | HTTP 状态码 / 耗时毫秒 / 传输层错误 |
| `{{from.id}}` `{{from.name}}` | 触发这次回调的条目 |
| `{{{{` `}}}}` | 转义成字面 `{{` `}}` |

为什么用 `body.` 前缀而不是直接 `{{a.b}}`：正文里出现 `status`、`ms` 这类同名字段是常事，
混在一个命名空间里，迟早会"填进去的是 HTTP 状态码，你以为填的是业务字段"。取不到的变量
按空串处理并在日志里点名 —— 静默变空串是最难查的一种。`msg` 的 `text` / `title` 同样支持这套模板。

这一层和条目自己的 `{{参数}}` 是两层，别混：**条目那层**的值来自"这次给了什么参数"，
**这一层**的值来自"远端这次返回了什么"。

#### 防环：链上不能调回祖先

回调调 webhook 是正常用法（A 的响应让程序去跑 B），但 A→B→A 这种环必须停得下来。
每条请求带着一条**链**（`path` = 这条链上已经跑过的条目 id，按顺序）：

| 情况 | 结果 |
|---|---|
| 目标 id 在链上（是**祖先**） | 阻断，日志写 `环已阻断（a→b→a）` |
| 链上长度已达 `maxDepth` | 阻断，日志写 `链深已达上限` |
| 其它 | 放行，新链 = 原链 + 目标 id |

判的是"祖先"不是"访问过"：A 的两个回调分别调 B 和 C，都能跑（兄弟不算环）；B 再想调回 A
才会被挡。真环第一步就停，不是"跑满 5 次再停"——后者会发 5 次请求、弹 5 个框。

#### 开关与白名单

config.json 顶层可选（**不写就是默认值**，老配置不用改）：

```json
"callback": { "enabled": true, "max": 5, "maxDepth": 5, "allow": [], "onQuiet": "notify", "popup": "native" }
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | `false` = 整块忽略，连日志都不写 |
| `max` | `5` | 一次响应最多执行几个动作（1~20） |
| `maxDepth` | `5` | 一条链最多几跳（1~20） |
| `allow` | `[]` | 非空时**只有列出的 id** 能被回调拉起。远端能间接决定"跑哪条命令"，留个闸 |
| `onQuiet` | `"notify"` | 定时任务触发的链：`notify` = 托盘提示 + 日志，`popup` = 照常弹框 |
| `popup` | `"native"` | 用哪套提示框：`native` = 系统消息框 + owner，`custom` = 自绘窗口（也认 `gui` / `window`）。写成别的值一律回落 `native` |

> `popup` 是**配置键**；动作里的 `"type": "popup"` 只是 `msg` 的别名，两处不相干。

"有没有人在看"是沿链继承的：定时任务触发的那条链，第三跳也不会半夜弹模态框；
你手动点出来的一条链，第二跳照常弹。

#### 日志

每一条回调都落在脚本目录的 `launcher.log`，一行一条，带时间戳：

```
2026-11-19 21:40:46  [cb] 执行 marker（链 hook-ok→marker）
2026-11-19 21:40:46  [cb] 执行 marker（链 hook-args→marker，args="C:\a b\c.txt"）
2026-11-19 21:40:46  [cb] 消息框 success：ok 分支（hook-ok / r1-mwnl8v）
2026-11-19 21:40:46  [cb] 消息框已关闭（success，native）
2026-11-19 21:40:51  [cb] 跳过 hook-loop：环已阻断（hook-loop→hook-loop）
2026-11-19 21:40:54  [cb] 检测到 _ql_callback，但这一块切不出来（响应不是合法 JSON？）—— 已忽略
2026-11-19 21:40:55  [cb] 模板变量取不到值（按空串处理）：body.data.path（hook-x / r2-…）
```

倒数第二条是刻意留的：真出现"说了要弹框却没弹"，先看这行 —— 它把"没有这个键"和
"有但切坏了"区分开了。最后一条同理：远端字段改名后，参数不会静默变成空串。

"有没有真的置顶"没法靠肉眼确认（被主窗口压住时，声音和日志都正常，就是看不见），
所以两套都有自检：

```bat
runtime\AutoHotkey64.exe launcher.ahk --selftest-cbmsg
:: {"n_exists":1,"n_topmost":1,"n_owner":1,"n_closed":1,"c_exists":1,"c_topmost":1,"c_closed":1}   退出码 0
```

`n_` 是 native（系统框）：真弹一条、在它挂着时用定时器查 `#32770` 的 `WS_EX_TOPMOST`
和 owner 是不是主窗口、再等它自己到点关闭；`c_` 是 custom（自绘框）：查 `Gui` 的
`WS_EX_TOPMOST` 与自动关闭。自检自己造一个 `+AlwaysOnTop` 的替身窗口当"主窗口"，
因为这条自检跑在真正的主窗口创建之前。

#### 不生效的地方

- **单跑 `ql --webhook spec.ini` 不执行回调**：那个进程只发一次请求、写 meta.ini 就退出，
  没有启动器实例，也没有"谁来看这个框"。要在终端里验回调，用 `ql run <条目> --wait`。
- 回调拉起的 webhook **不占结果面板**（不会把你正在看的响应顶掉），它的结果靠自己的
  `msg` 回来说。
- 回调跑一个 cmd，那条 cmd 自己又去 `ql run …` —— 那是**另一个进程发起的新请求**，
  链信息过不去。任何进程内方案都拦不住，只能靠你自己别把脚本写成环。

### 响应不对劲？在终端手跑一遍

界面里点一次请求，出问题时你只看到一个状态码。想看清"到底发了什么、回了什么"，
可以直接把子进程那份 spec 手工跑一遍 —— 不用开界面、不用翻临时目录：

```bat
:: spec 可以自己造一份，也可以从 %TEMP%\ql-http\<id>\spec.ini 拷出来改
ql --webhook C:\path\spec.ini            :: 什么都不打，只写 meta.ini / body.txt（老行为）
ql --webhook C:\path\spec.ini --json     :: 结果以 JSON 打到 stdout
ql --webhook C:\path\spec.ini --body     :: 只打响应正文，给管道用
ql --webhook C:\path\spec.ini --body | jq .data.items[0]
```

`--json` 输出**一行**，字段固定：

| 字段 | 含义 |
|---|---|
| `ok` | 请求本身跑完了没有（连接层）。4xx/5xx 也是 `true` —— 那是"有响应的失败"，正文照给 |
| `status` / `ms` / `len` | 状态码 / 耗时（毫秒）/ 正文长度 |
| `error` | 连接层错误（超时、DNS、TLS…），成功时是空串 |
| `body` | 响应正文。download 模式没有这个字段，换成 `file` / `name` / `size` / `skipped` |
| `spec` | 实际用的 spec 路径 —— 相对路径没解析对、引号被吃这类问题一眼看出来 |

退出码不变：`0` 正常 / `2` spec 读不到 / `3` 缺 `Url` 或 `OutDir`。
但带 `--json` 时**失败也会往 stdout 打一个 `{"ok":false,...}`**，脚本可以直接解析，
不用靠退出码猜（不带 `--json` 时保持安静，和以前一样）。

开关只决定"打印什么"，不影响请求本身，也不影响 `meta.ini` 的写法 ——
主进程调子进程时压根不带它们。两个开关都给时 `--json` 优先。

### download 类型（下载小文件）

和 `webhook` 共用同一套联网代码（`--webhook` 子进程；缺省 `WinHttp`，写了 `bindIp` 或 `resolve` 时切 libcurl 通道，见上方「绑定源 IP」「域名解析指向」），区别只有一处：
响应体**按二进制**写进文件，而不是当文本塞进结果面板。
所以它同样不阻塞界面，超时、错误码翻译、请求头这一套行为全都一样。

> 刻意做小：文件一次性进内存、先写 `.part` 再改名，**不做**断点续传、分片下载、校验和、进度条。
> 目标场景是「配置文件、图标、脚本、几十 KB 到几 MB 的附件」，不是下载 ISO。

| 字段 | 默认 | 说明 |
|---|---|---|
| `target` | — | 下载地址（http/https），必填。可以写 `{{变量}}` 模板 |
| `savePath` | `%USERPROFILE%\Downloads` | 保存目录。支持相对路径（按脚本目录解析）、`%USERPROFILE%` / `%TEMP%` 这类环境变量、UNC 路径；不存在会自动创建（含多级） |
| `fileName` | 远端文件名 | 省略时自动取：`Content-Disposition` 优先，其次 URL 最后一段（就是 `curl -O` 的行为）。非法字符会被换掉 |
| `timeout` | `15` | 秒，上限 120 |
| `bindIp` | — | 绑定源 IP；留空走 WinHttp，填了切 libcurl 通道（同 webhook 的 `bindIp`，见上方「绑定源 IP」） |
| `resolve` | — | 域名解析指向（`curl --resolve` 等价）；留空走 WinHttp，填了切 libcurl 通道，见上方「域名解析指向」 |
| `headers` | — | 对象 `{"X-Token":"abc"}` 或数组 `["Name: Value"]`，内网下载要鉴权时用 |
| `onExists` | `skip` | 同名文件已存在时：`skip` 跳过 / `overwrite` 覆盖 |
| `backup` | `true` | 覆盖前是否把原文件复制成 `xxx.bak`（`onExists=skip` 时无意义） |
| `reload` | `false` | 下载成功后自动重载配置（拉取 `config.json` 时用） |
| `group` | — | 归到哪个分组 |
| `params` | — | 模板变量声明；写了才能带运行时参数（`target` / `fileName` / `savePath` 都支持 `{{name}}`） |

```jsonc
{
  "id": "dl-demo",
  "name": "下载示例文件",
  "type": "download",
  "target": "https://example.com/files/report.pdf",
  "savePath": "%USERPROFILE%\\Downloads",
  "fileName": "",            // 留空 → 用远端文件名（含中文、空格都没问题）
  "onExists": "skip",
  "backup": true,
  "timeout": 30
}
```

下载完，结果面板会写明「存到哪、多大、耗时多久」；被跳过时明确说「文件已存在，按跳过处理」。
两种情况都不写坏文件：

- **只认 2xx**：404 / 500 的错误页不会被当成文件存下来（否则目录里会多出一堆 HTML）；
- **先写 `名字.part` 再改名**：中途断线不会留下一个"看起来完整"的半截文件。

想让下载目标也能带参数，声明 `params` 即可，例如「下载某天的报表」：

```jsonc
{
  "name": "下载每日报表",
  "type": "download",
  "target": "https://intranet.example.com/report/{{day}}.xlsx",
  "savePath": "D:\\报表",
  "fileName": "报表-{{day}}.xlsx",
  "params": [{ "name": "day", "label": "日期", "default": "today" }]
}
```

### jsonfile 类型（看本地配置文件：JSON / YAML / TOML）

本机硬盘上有一份配置文件，想用这个工具那套「可折叠的树 + 字段搜索 + `jsonPath` 取值」
去看它 —— 这就是 `jsonfile`。**它不发任何网络请求**，AHK 直接把文件读出来交给页面。

按**扩展名**选解析器，不从内容猜：YAML 几乎能把任何文本都解析成"一个标量"，
猜错的代价是纯文本文件被当成"只有一个字符串的 YAML"，比不解析更让人困惑。

| 扩展名 | 解析器 | 备注 |
|---|---|---|
| `.json` | 浏览器内置 `JSON.parse` | 原来的行为 |
| `.yaml` / `.yml` | js-yaml 5.5.0 | 多文档（`---`）自动包成数组 |
| `.toml` | smol-toml 1.9.1 | 日期转成 ISO 字符串 |
| 其它（`.txt` / `.log` / 无扩展名） | 也试一把 `JSON.parse` | 失败按原文显示，**不报"解析失败"** |

三种格式解析完都是**普通对象/数组**，所以后面的树、折叠、搜索、`jsonPath`
是同一套代码，不是三份实现。

```jsonc
{
  "id": "cfg",
  "name": "查看 config.json",
  "type": "jsonfile",
  "target": "file://c:\\app\\data.json",     // 三种写法都认，见下
  "jsonPath": "items[0]",                     // 可选：只看某个字段
  "group": "dev"
}
```

带参数（配合 `type: "path"`，Tab 会按目录补全）：

```jsonc
{
  "id": "vj",
  "name": "看 JSON",
  "type": "jsonfile",
  "target": "file://{{path}}",
  "params": [{ "name": "path", "label": "文件", "type": "path", "placeholder": "C:\\x\\data.json" }]
}
```

`target` 的写法：

| 写法 | 结果 |
|---|---|
| `file://c:\example\data.json` | 反斜杠、两个斜杠 —— 手写最顺手的一种 |
| `file:///C:/example/data.json` | URL 规范的三斜杠 |
| `C:\example\data.json` | 裸绝对路径 |
| `data\x.json` | 相对路径，按**脚本目录**解析 |
| `file://server/share/x.json` | UNC，按 `\\server\share\x.json` 处理 |
| `%TEMP%\x.json` | 环境变量会展开 |

路径里的 `%20` 这类百分号编码会自动解开（从浏览器地址栏复制过来的路径一定是编码过的）。

| 行为 | 说明 |
|---|---|
| 面板显示 | 方法徽标是 `FILE`，地址行是**解析后的绝对路径**，状态行是「已读取 · 体积 · 耗时」——不显示 HTTP 状态码，因为这个功能根本没有请求 |
| 复用 webhook 的显示 | JSON 树、折叠、`Ctrl+F` 查找、字段复制、`jsonPath` 提取、只看结果 / 完整内容切换，全部和 webhook 一致 |
| 展开全部 / 折叠全部 | 有树的时候面板上有这两个按钮。折叠时**保留最外层**——连根一起收起来就只剩一行「{ 57 个字段}」，那不是折叠，是把内容藏了 |
| 元信息里的格式 | 正文上方会标一行 `JSON` / `YAML` / `TOML`，多文档 YAML 再加一句「N 个文档」 |
| 解析失败 | **正文照常按原文显示**，元信息里写清坏在哪：「解析失败：deficient indentation（第 3 行第 1 列）」。YAML / TOML 的报错都带行列，比 JSON 那个 `Unexpected token at position 42` 有用 |
| 不是配置文件 | `.txt` / `.log` 这类不认识的扩展名会试一把 JSON，失败就按原文显示并标注「不是 JSON，按原文显示」——用户本来就没说它是 JSON，报语法错只会让人以为文件坏了 |
| 手动刷新 | 面板上有「刷新」按钮，重新读一遍文件。**不做自动刷新** —— 那会让它和 webhook 的行为分叉 |
| 大小上限 | `.json` 和纯文本 8 MB；`.yaml` / `.toml` **2 MB**。差别在解析耗时：实测 8 MB 的 YAML 要 1.1 秒（`JSON.parse` 6 ms），同步解析会把界面按住。超了一律报错不读，截断过的配置一定解析失败，退化成纯文本反而让人以为文件坏了 |
| 编码 | 自动认 BOM（UTF-8 / UTF-16 都行）；无 BOM 的 GBK 文件会按 936 再读一次 |
| 定时任务 / `ql` | 和 webhook 一样能挂调度、能用 `ql run <id>` 跑（结果打到 stdout 的是一行摘要） |

#### YAML / TOML 的几处差异（用之前值得知道）

| 现象 | 原因 | 处理 |
|---|---|---|
| 多文档 YAML（`---` 分隔）显示成一个数组 | 一份文件里有 N 个文档，没别的办法同时装下 | 元信息标「N 个文档」，树根是数组 |
| `on: yes` 显示成字符串 `"yes"`，不是 `true` | js-yaml 默认按 **YAML 1.2** 解析，1.2 里只有 `true/false` 是布尔（1.1 的 `yes/no/on/off` 不是） | 按 1.2 理解。GitHub Actions 的 `on:` 键不受影响（键名仍是 `"on"`） |
| TOML 的日期显示成 `2024-01-02T03:04:05.000Z` | TOML 解析器返回 `Date` 对象，而树渲染只认普通值 | 解析后统一转成 ISO 字符串，所以不会画成 `{ }` |
| 带锚点的 YAML 可能出现「（循环引用）」 | `a: &x {self: *x}` 在 YAML 里合法，能造出真正的环 | 解析后过一遍规范化，环替换成提示，否则递归渲染会爆栈 |
| 自定义标签（`!Foo`）报「unknown tag」 | 默认 schema 不认自定义标签，**这也是安全边界**：`!!js/function` 不会被执行 | 按原文看，或用标准 YAML 重写 |

#### 这两个解析器从哪来

放在 `ui/vendor/`，**是原样引入的静态文件，不是 npm 依赖**：没有 `package.json`、
没有 `node_modules`、没有构建步骤，和 `ui/pinyin.js` 一样由 `<script>` 直接加载。

| 文件 | 版本 | 许可 | 来源与改动 |
|---|---|---|---|
| `js-yaml.min.js` | 5.5.0 | MIT | 官方 UMD 产物 `dist/browser/js-yaml.umd.min.js`，只补了许可头、去掉末尾指向 `.map` 的注释 |
| `smol-toml.js` | 1.9.1 | BSD-3-Clause | 官方 `dist/index.cjs` 原样包进一层 IIFE 垫片（它自带全部依赖、零 `require`），全局名 `smolToml` |

升级时按同样方式重做一次即可，命令写在「实现要点」的第 78 条。

> 为什么不用浏览器直接 `fetch('file://…')`：页面本身是 `file://` 装载的，
> Chromium 默认禁止 `file://` 页面去取另一个 `file://` 文件（不一致的 opaque origin），
> 要放开得给整个 WebView2 加 `--allow-file-access-from-files`，为一个读 JSON 的功能不值当。

### 拉取在线配置（两个入口）

把远端一份 `config.json` 下载下来覆盖本地，然后立刻重载 —— 用来在多台机器间同步配置。

**方式 1：底部按钮。** 界面右下角「拉取在线配置」（在「编辑配置」右边）→ 弹层里填网址 → Enter。
下载先落到临时目录，**校验首字符是 `{` 才替换**；替换前把原文件备份成 `config.json.bak`。
拉到的是登录页/错误页时直接拒绝，本地配置一个字节都不动。

**方式 2：写进 config.json，用搜索框运行。** 配置里已经有这条示例（`id: pull-config`，地址是假的）：

```jsonc
{
  "id": "pull-config",
  "name": "拉取在线配置",
  "type": "download",
  "target": "https://example.com/quicklaunch/config.json",   // ← 换成你自己的地址
  "savePath": ".",              // "." = 脚本目录
  "fileName": "config.json",
  "onExists": "overwrite",
  "backup": true,
  "reload": true                // ← 下载完自动重载，不用再点「重载配置」
}
```

两个入口的区别只在于「谁负责校验」：

| | 底部按钮 | config 里的 download 条目 |
|---|---|---|
| 网址来源 | 手动输入（记住上次填的，存在 localStorage） | 写死在配置里 |
| 校验 | 下载到临时目录 → 检查是 JSON → 备份 → 替换 | 直接写目标文件（`reload: true` 时自动重载） |
| 适合 | 临时换一份配置试试 | 固定同步源，当成日常动作 |

> 底部按钮那条路更"保险"：因为它先落到 `%TEMP%`，验证通过才动本地文件。
> 配置条目走的是通用下载逻辑 —— 如果你把它指向 `config.json`，建议配上 `"backup": true`，
> 万一远端给的是错误页，还能从 `config.json.bak` 恢复。

### 请求不通时，怎么判断是网络问题还是配置写错

| 看到什么 | 说明 | 怎么处理 |
|---|---|---|
| `429` / `503` + 有响应正文 | 服务端限流或过载 | 降频、加 Token，或换接口 |
| `401` / `403` + 有响应正文 | 鉴权/权限问题 | 检查 `headers` 里的 Token |
| 无状态码 · `连接被中断 0x80072EFE` | **TCP 连上了，但 TLS 握手被 RST** | 网络层被干扰/域名被阻断，或代理不通 |
| 无状态码 · `域名解析失败 0x80072EE7` | DNS 查不到主机 | 域名拼错、DNS 污染、走了错的代理 |
| 无状态码 · `TLS 握手失败 0x80072F8F` | 系统未启用 TLS 1.2 / 证书不受信 | 检查系统与证书 |
| 无状态码 · `请求超时（超过 N 秒）` | 链路慢或服务不响应 | 调大 `timeout`，再查网络 |

写了 `bindIp` 或 `resolve` 的条目走 libcurl 通道，同一类问题文案不同，末尾带 `（curl 错误号）`：

| 看到什么 | 说明 | 怎么处理 |
|---|---|---|
| `绑定源 IP 失败：<IP> 不是本机可用地址（curl 45）` | `bindIp` 不是本机网卡上的地址 | 用 `ipconfig` 查本机 IP；或换一块网卡的地址 |
| `resolve 里没有匹配目标主机的条目：<host>:<port>…` | `resolve` 的 `host:port` 没对上 `target`（可能端口写错） | 按提示补一条 `host:port:地址`（https 默认 443、http 默认 80） |
| `resolve 条目不对：…` | `resolve` 的地址不是 IP、端口不对或格式缺一段 | 改成 `host:port:IPv4/IPv6` 或对象写法 |
| `域名解析失败：…（curl 6）` / `无法连接到服务器：…（curl 7）` | DNS 查不到 / 端口不通或防火墙拦截 | 同上面 WinHttp 的 `0x80072EE7` / `0x80072EFE` 两行；用了 `resolve` 时先核对映射 IP 与端口 |
| `连接超时：服务器没有在 N 秒内完成请求（curl 28）` | 整次传输（连接 + 接收）超过 `timeout` | 调大 `timeout`，再查网络 |
| `证书校验失败：…（curl 60）` / `TLS/SSL 握手失败：…（curl 35）` | 证书不受信 / TLS 握手失败 | 检查系统与证书（证书必须能被 Windows 系统证书库信任） |
| `缺少 libcurl 库：…\lib\libcurl-x64.dll` | `bindIp` / `resolve` 条目需要这个 DLL，但文件不见了 | 从仓库/发行包把 `lib\libcurl-x64.dll` 放回去，或删掉该条的 `bindIp` / `resolve` |

> 一句话区分：**带状态码的是"服务端回话了"（限流、鉴权、路径错），没有状态码的是"根本没聊上"（网络、代理、DNS、TLS）**。

### `target` 的解析规则（按 type 区分）

| type | `target` 怎么处理 | 例子 |
|---|---|---|
| `cmd` | **原样**交给 cmd，绝不按路径改写 | `ipconfig /all` → `ipconfig /all` |
| `url` | 原样 | `ms-calculator:`、`https://…` |
| `webhook` / `download` | 原样（是网址，不是路径） | `https://api…` → 原样 |
| `jsonfile` | 原样交给 AHK 解析（`file://` 剥壳 / `%20` 解码 / 环境变量 / 相对路径都在 AHK 侧做） | `file://c:\x\y.json` → 原样传下去 |
| `folder` / `ahk` | 一律当路径，相对路径按脚本目录解析 | `docs` → `<脚本目录>\docs` |
| `app` | 绝对路径/协议原样；`.`、`..` 或带分隔符的相对路径按脚本目录解析；**裸命令名**交给 PATH | `.\tool.exe` → `<脚本目录>\tool.exe`；`notepad.exe` → 交给 PATH |

> 早期版本这里有个 bug：所有 `target` 都被无条件当成相对路径拼上了脚本目录，
> 于是 `cmd` 类型的 `ipconfig /all` 变成 `C:\…\wv2-launcher\ipconfig /all`，
> cmd 报「`C:\…\ipconfig` 不是内部或外部命令」。见下方踩坑 11。

UNC 路径（`\\server\share\…`）在所有 type 下都算**绝对路径**：不会被拼上脚本目录，
`workdir` / `icon` 也一样（会先把 `//` 归一成 `\\`）。细节见「局域网共享」一节。

`icon` 留空时，会自动从 `target` 的 exe 里提取图标（`SHGetFileInfo` → GDI+ → PNG 缓存到 `%TEMP%\quicklaunch-icons`）；
提取不到就退化成"首字 + 渐变色"头像（截图里的"计算器"就是这种）。

### 局域网共享（UNC 路径 `\\服务器\共享`）

开了 SMB 共享之后，UNC 路径可以直接写进配置，**不需要映射盘符**：

```jsonc
{
  "name": "共享上的工具",
  "type": "app",
  "target": "\\\\nas01\\工具\\tool.exe",      // JSON 里反斜杠要写两遍
  "workdir": "\\\\nas01\\工具",                // 可选
  "args": "",
  "icon": "\\\\nas01\\工具\\tool.png"          // 可选
}
```

前面几节记的是 `\\nas01\…` 这种**视觉效果**，写进 JSON 时必须转义成 `"\\\\nas01\\…"`。
`folder` / `ahk` / `cmd` 类型同样支持；`cmd` 的 `target` 是一整条命令行，UNC 出现在哪里都不会被改写。

**能用的部分（都实测过）**

| 场景 | 结果 |
|---|---|
| UNC 上的 exe 启动 | ✅ 原样 `CreateProcess`，工作目录不受影响 |
| `workdir` 设成 UNC | ✅ 普通程序直接生效（子进程 cwd 就是共享目录） |
| 运行时参数是 UNC 路径（含空格、中文、结尾反斜杠） | ✅ 引号翻倍处理，见踩坑 27 |
| UNC 上的 `.bat` / `.cmd` | ✅ 自动改成 `cmd /c pushd "…" && …` |
| `cmd` 类型 + UNC `workdir` | ✅ 自动改成 `pushd "…" && 命令` |
| 从共享上的 exe 提图标 | ✅（首次会多等几百毫秒，走网络） |
| `icon` 指向共享上的 png | ✅ `file://///服务器/共享/x.png` WebView2 认 |
| 参数态按 `Tab` 补全 | ✅ `\\服务器\` 后面能列出共享名（`NetShareEnum`），共享目录里照常列子目录 |
| `\\?\UNC\服务器\共享\…` 长路径前缀 | ✅ 原样透传 |

**几个要留意的地方**

- **首次访问会顿一下**：第一次用 UNC 路径时 Windows 要建 SMB 会话、Defender 也要扫一遍，
  实测冷启动一个 exe 要 8 秒、热启动 130ms。这段卡顿发生在 `Run` 之前（`FileExist` 查目标），
  属于系统行为，不是程序在等。
- **共享掉线时**：`FileExist` 大约 2 秒后返回失败，界面会卡这 2 秒，然后提示「文件不存在：…」。
  提示是对的，只是要等。别把热键和共享盘配在一起当救命工具。
- **凭据**：用的是当前 Windows 登录身份。共享需要别的账号时，先在资源管理器里连一次并勾选
  「记住凭据」，程序这边就通了（不然 `FileExist` 直接失败）。
- **`\\服务器` 单独一层不是目录**：Windows 的 `DirExist` 对它永远返回假，所以补全单独走了
  `NetShareEnum`；这一步只查这一台机器，不会去"浏览网络"，也不会弹认证框。
- **`pushd` 要占一个盘符**：`cmd` 类型 / 批处理用 UNC 工作目录时，靠 `pushd` 临时映射一个盘符
  来绕过「cmd 不认 UNC 工作目录」。进程退出会释放，但如果**盘符全被占满**（映射的网盘、
  WebDAV 一大堆），`pushd` 会失败，命令就不执行了（控制台会留下系统报错）。
  实测踩过：连续跑测试留下的几个 `cmd /k` 窗口各占一个盘符，26 个字母耗尽之后连
  `dir \\服务器\共享` 都开始报「指定的路径无效」，`net use` 显示还有 6 个映射指向同一条共享。
  遇到"明明共享还在却访问不了"，先 `net use` 看看是不是这个。
  `tools/unc-probe.ahk` 现在跑完会把这一轮自己映射的盘符还回去（只删自己新弄的那些），
  并在日志开头写上「空闲盘符=」，见踩坑 41。

---

## 五、实现要点（也是踩过的坑）

0. **⭐ 最隐蔽的坑：绝对不能在「隐藏窗口」上创建 WebView2，否则屏幕上就是纯白窗口。**
   最初的写法是 `g.Show('w820 h580 Hide')` 先把窗口建好但藏着，然后在这个看不见的窗口上
   `CreateControllerAsync`，等页面加载完再 `g.Show()`。结果是：`NavigationCompleted` 报
   success、`CapturePreview` 抓出来是完整 UI、JS 消息全通——**但屏幕上什么也没有，只有一个白窗口**。
   原因是 DirectComposition 的视觉树没挂到这个"创建时不可见"的宿主窗口上。
   更坑的是：用 `CapturePreview` 验证看不出问题（它抓的是网页位图，绕过了窗口合成），
   只有真的看屏幕 / 用桌面 BitBlt 截屏才会发现。
   正确做法：**先让窗口真正显示出来，再创建控制器**；创建后再补一次 `Fill()` + `IsVisible := 1`。
   如果不想开机弹窗（`ShowOnStart=0`），就先 `Show('x-32000 y-32000 ... NA')` 摆到屏幕外"显示"着，
   建完控制器再 `Hide()`。另外加了 `ReadyWatchdog`：9 秒内收不到页面 `ready` 消息就弹诊断框，
   把导航结果和 URL 报出来，避免再出现"静默白屏"。

1. **WebView2 不是 ActiveX**：`AddActiveX` 那套走不通，必须 `CreateCoreWebView2EnvironmentWithOptions`。
   而且要先 `AddScriptToExecuteOnDocumentCreatedAsync` 注入数据再 `Navigate`，否则页面拿不到配置。

2. **`#Warn` 会卡死脚本**：AHK v2 默认把警告弹成模态框，在无控制台的 GUI 脚本里就是"界面永远不出现"。
   本项目在脚本头显式 `#Warn All, Off`。调试期想开就临时改成 `#Warn All, MsgBox`。

3. **GDI+ 反复 Startup/Shutdown 会导致进程崩溃**：连续提取多个图标时，每次都配对调用
   `GdiplusStartup` / `GdiplusShutdown`，第二次就 ACCESS_VIOLATION。改成进程内只初始化一次、不主动 Shutdown（见 `EnsureGdip()`）。

4. **`file://` 页面里 `fetch()` 读本地 JSON 会被 CORS 拦**：所以 AHK 用 `FileRead` 读 `config.json` 原文，
   通过 `AddScriptToExecuteOnDocumentCreated` 注入成 `window.__BOOTSTRAP__`，AHK 完全不用解析 JSON（省掉一个 JSON 库）。
   JS 侧就 `JSON.parse` 免了，直接是对象。

5. **WebView2 事件回调里不能 `await` 异步方法**（库的线程模型限制），所以 `ExecuteScriptAsync` 都是"发射后不管"。

6. **⭐ 拖拽：用 WebView2 官方的「非客户区」支持，别自己搬窗口。**
   正确做法只有两步：AHK 侧 `wv.Settings.IsNonClientRegionSupportEnabled := 1`，CSS 侧给标题栏
   `-webkit-app-region: drag`（按钮上加 `no-drag`）。之后 WebView2 会把这块区域命中测试成
   `HTCAPTION`，窗口移动完全交给 Windows 的移动循环——平滑、零闪烁、松手即停、多显示器边界都对。

   我最初的三版实现都踩了坑，值得记下来：
   - **第一版（轮询）**：页面 `pointerdown` 发消息，AHK 用 `SetTimer` 每 10ms `Gui.Move` 跟随鼠标。
     问题一：10ms 重排一次 WebView2 合成层，**拖拽时窗口狂闪**。
     问题二（致命）：**AHK v2 的 `SetTimer()` 没有返回值**，写成 `dragTimer := SetTimer(...)`
     时 `dragTimer` 恒为空串，`StopDrag()` 里的 `if dragTimer` 永远为假 → **定时器根本停不掉**。
     于是第二次拖动时两个定时器同时跑、互相拉扯，窗口瞬间飞出屏幕，只能杀进程重启。
   - **第二版（`PostMessage` 伪点击）**：给窗口发 `WM_NCLBUTTONDOWN + HTCAPTION` 骗系统进移动循环。
     在带标题栏的普通窗口上有效，但这个启动器是 `-Caption +ToolWindow`，实测纹丝不动。
   - **第三版（原生非客户区，但没生效）**：代码写对了，可拖拽依旧闪烁 + 左右晃动。
     根因是个很蠢的**作用域 bug**：`BuildUi()` 里漏写 `global ... , ncDrag`，
     于是 `ncDrag := true` 只写进了**函数的局部变量**，而 `StartDrag()` 和 `InjectBootstrap()`
     读的是全局 `ncDrag`（永远是 false）。结果就是：设置明明成功了（回读 `after set: 1`），
     程序却始终判定「原生拖拽不可用」，一直走轮询兜底 —— 于是闪烁和双计时器晃动全都还在。
     **教训**：AHK v2 里函数内赋值默认是局部变量，`global` 声明漏一个名字就静默失效，
     而且我上一轮"验证"时读的正是同一个函数里的局部变量，等于自证成功，把 bug 盖住了。
     现在用 `WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE` 作为判据：只有这两个消息出现，
     才证明窗口移动真的由系统循环接管（实测已出现，且轮询调用次数为 0）。

   代码里保留了轮询作为兜底（运行时太老、开不了该设置时用），由 `nativeDrag` 标志从 AHK 注入给前端，
   前端据此决定加 `nc-drag` 类还是发 `drag-start`。兜底路径也重写过：固定用同一个
   `FollowMouseTick` 函数 + 全局偏移量，`SetTimer` 幂等，不会再出现计时器叠加。

9. **托盘菜单要整个接管**：AHK 默认托盘子菜单是英文的 Pause / Suspend / Reload / Exit。
   用 `A_TrayMenu.Delete()`（不带参数 = 全删）清空后重新 `Add`，只留
   「编辑配置 / 重载配置 / 重启软件 / 退出软件」。
   「重启软件」用 `Run('"' A_AhkPath '" /restart "' A_ScriptFullPath '"')` 再 `ExitApp()`，
   `/restart` 会让新实例等旧进程退出后接管（实测连续重启 3 次，3 个不同 PID 都正常）。

10. **关闭窗口 ≠ 退出程序**：`-Caption` 窗口没有系统关闭按钮，页面右上角的 ✕ 走 JS → AHK 消息，
    必须只调 `g.Hide()`。同理 `Gui.OnEvent('Close')`（Alt+F4 会触发）也要改成隐藏。
    否则一关窗口进程就没了，全局热键自然也就唤不出任何东西。
    真正退出的唯一入口是托盘菜单的「退出软件」。

7. **Win10 没有 DWM 圆角**，只能用 `SetWindowRgn` 裁一个圆角矩形；代价是窗口阴影会消失
   （想把阴影要回来就把 `CornerRadius` 设 0，牺牲圆角换阴影，二选一）。

8. **图标路径用 `file:///` 加载**：`<img src="file:///C:/...png">` 在 `file://` 页面里是允许的
   （图片不受 CORS 限制，但 `fetch` 受限）。

11. **⭐ `target` 不能一刀切当路径解析**：原 `normalizeItem()` 对每个条目都做了 `absPath(it.target)`，
    本意是支持 `target: "."` / `args: "config.json"` 这类相对写法，结果把 `cmd` 类型的
    `ipconfig /all` 也拼成了 `C:\…\wv2-launcher\ipconfig /all`，cmd 报
    「`C:\…\ipconfig` 不是内部或外部命令，也不是可运行的程序」。
    修法：把"路径解析"从归一化阶段拆出来按 type 判定（`resolveTarget(type, p)`）——
    `cmd`/`url` 原样、`folder`/`ahk` 一律当路径、`app` 只解析明确的相对路径，
    裸命令名留给 PATH。AHK 侧同步补了两处：`cmd` 用 `A_ComSpec ' /s /k "' target '"'`
    （`/s` 让 cmd 只剥掉首尾引号，命令里自带的引号能保住）；`app` 在 `FileExist` 失败时
    先按脚本目录兜一次，裸命令名不报"文件不存在"、放行给 PATH。
    顺带收紧了 `isProtocol()`：原正则 `/^[a-z][a-z0-9+.-]*:/i` 会把 `C:` 也匹配成协议
    （结果凑巧一致，但语义是错的），现已排除盘符形式。

12. **⭐ webhook 请求必须丢给子进程**：`WinHttp.WinHttpRequest` 是同步调用，
    在主脚本线程里发就是"整个窗口假死到请求结束"（超时 10 秒 = 10 秒拖不动、Esc 也按不了）。
    现在主进程写 `spec.ini` → 起一个 `--webhook` 子进程 → 每 120ms 看 `meta.ini` 出没出现。
    顺带发现：**WinHttp 的 `SetTimeouts` 有 ~4 秒地板**——配 1 秒、3 秒都在 4015ms 才报错，
    配 5 秒却能正常等到 6 秒的响应，说明它并不按你给的值精确生效。
    所以真正的超时改成主进程兜底：`deadline = timeout + 1s`，到点直接杀子进程并回「请求超时」。

13. **`JsonStr` 取不到数字**：前端 `postMessage` 过去的 `timeout` 是真正的 JSON 数字（不是字符串），
    而 `JsonStr` 的正则只匹配 `"key":"value"` 这种带引号的形式，取出来是空串，
    接着 `Integer('')` 就抛 `Parameter #1 of Integer.Call requires a Number`。
    补了个 `JsonNum(text, key, default)` 专门吃数字，同时兼容写成字符串的老写法。

14. **AHK 的变量名不能和内置函数撞**：写日志临时用了 `log`，而 `Log()` 是内置数学函数
    （AHK 标识符不区分大小写），赋值时直接报 "This Func cannot be used as an output variable"。
    更阴的是：发生在定时器线程里时表现为**静默失败**（文件根本没写出来，也没有任何提示）。
    排查这类问题建议一开始就挂 `OnError` 把错误写进日志文件。
    同类的还有**函数定义的位置**：AHK v2 执行到第一个函数定义就结束自动执行段，
    所以函数只能放在脚本末尾。给 HTTP 执行器（那时还是独立的 `webhook.ahk`）加错误码翻译时，我把 `CleanComError()`
    定义插在了主流程中间，结果它后面的"写 meta.ini / 退出"全变成死代码——
    进程正常退出（退出码 0），但主进程永远等不到 `meta.ini`，只能撞上超时兜底。

15. **控制字符会让整条消息被丢掉**：响应正文里万一带 `\x00-\x1F`（BEL/ESC 之类），
    `PostWebMessageAsJson` 会因为"不是合法 JSON"整条丢弃，前端什么也收不到。
    `JsonQuote` 里补了把剩余控制字符转成 `\u00XX` 的处理。

16. **⭐ `0x80072EFE` 不是被限流，是 TLS 握手被重置**：自带示例「查公网 IP」报
    「(0x80072EFE) 与服务器的连接意外终止 Source: WinHttp.WinHttpRequest」，第一反应是 ipify 限流。
    实测（用 curl，完全绕开本工具）：`Trying 104.26.13.205:443… Connected… Recv failure: Connection was reset`
    —— TCP 三次握手成功，ClientHello 一发出去就被 RST。
    同一台机器同一时刻，`api64.ipify.org`、`ipinfo.io`、`ifconfig.me`、`ip-api.com` 全部 200，
    只有 `api.ipify.org` 不通，是**域名级阻断**，与请求参数、限流都无关。
    另外用项目自身的执行器（那时还是独立的 `webhook.ahk`）对两个域名各发一次：`api.ipify.org` 844ms 断、`api64.ipify.org` 2172ms 拿到 `{"ip":"…"}`，
    证明代码路径没问题。
    处理：示例接口换成 `api64.ipify.org`；错误码补全中文映射（`0x80072EE7/EFD/EFE/F8F/80090308/800B0109/800C0005…`）；
    顺手截掉 AHK COM 异常尾巴（`Source:` / `HelpFile:` / `HelpContext:`），那串东西对用户没用。
    教训：**报错里带 `0x` 的都发生在"还没拿到 HTTP 响应"的阶段**，和 4xx/5xx 是两条完全不同的排查路径。

17. **`hidden` 属性压不住组件自己的 `display`**：`.section.grow{display:flex}`、`.hint{display:inline-flex}`
    这类规则会盖掉 `hidden` 默认的 `display:none`，表现为参数面板和列表**同时显示**、footer 提示关不掉。
    加一条 `[hidden]{display:none !important}` 一劳永逸 —— HTML 的 `hidden` 本来就该是强语义。

18. **退出参数态时别把整串留在输入框**：最初 Esc 后保留「记事本 x.txt」，本意是方便继续改，
    但列表会按整串做多词匹配 → 0 条结果，用户看到空列表以为坏了。
    改成退出即回到主体（「记事本」），参数留在历史里，重新打空格按 `↑` 就能取回。

19. **启动成功后必须清掉参数态**：否则下次唤出还停在上一轮（输入框空着、主体还锁着），
    新输入会被拼到旧主体后面 —— 实测表现是"点第二条命令，执行的却是第一条"。

20. **AHK 的隐式字符串拼接会咬人**：拼 JS 字符串时写成 `"前缀" tag "后缀"`，某些位置会被解析器
    当成标识符，报 `Missing """`。统一用 `.` 显式连接（`"a" . tag . "b"`），别图省事。

21. **⭐ 拼音表要处理 `ü`，而且必须在 NFD 之后处理**：第一版写的 `-replace 'ü','v'`，
    `绿` 出来是 `lu` 而不是 `lv` —— 因为源数据是带声调的 `lǜ`，先做 NFD 拆出来的是
    `l + u + U+0308（组合分音符）`，根本没有"预组合的 ü"可以替换。
    正确顺序是：先 NFD → 遇到 `U+0308` 把前面的 `u` 换成 `v` → 丢掉其余 `U+0300-036F` 声调。
    现在 `绿` → `lv`、`旅行` → `lvxing`。顺带说明为什么拼音表只收 GB2312 6763 字：
    全 CJK 基本区 20902 字要 150KB，而 GB2312 只要 42KB、覆盖日常应用名的 99%；
    剩下的生僻字走字面匹配，不影响使用。

22. **⭐ 模糊匹配和"参数态"必须彻底解耦**：加拼音/模糊打分时最容易踩的是让模糊分参与
    「要不要进参数态」的判断。一旦那样，`vs c` 这种半截输入会被模糊匹配拽进 VS Code 的参数态，
    用户接着打的字全被当参数吃掉。
    现在分工很明确：`uniqueMatch()` 只认**完整名字 / 关键词 / 词边界前缀**，一个字符都不模糊；
    `scoreOf()` 只决定列表顺序。两套逻辑各管一段，测试里也各有用例锁着。

23. **分数档位是硬边界，频率加成只能是"小费"**：一开始把使用频率加成上限设成 18%，
    结果 `92 × 1.18 = 108` —— 一个天天用的条目，只要名字前缀命中就能压过名字全等的条目，
    等级感直接垮掉。改成 8%（`92 × 1.08 = 99.36 < 100`），刚好只够在**同一档**里排序。
    这类"权重调参"必须用具体数字验算，凭手感设百分比一定会出问题。

24. **异步补全要带 `reqId` 并丢弃过期结果**：Tab 补目录是「页面请求 → AHK 读盘 → 页面填回去」，
    中间有几十毫秒。用户很可能已经继续打字了，如果回来就无脑覆盖，会出现"补全把刚打的字吃掉"。
    现在每个请求带 `reqId`，回包时先比对**当前输入框内容是否还是发起请求时的那份**，
    不一致就直接丢弃；同时 3 秒超时兜底（AHK 没响应时退化成补空格）。

25. **`usage.json` 用「临时文件 + 改名」写**：直接覆盖写，如果在写入过程中退出（或断电），
    文件会是半截 JSON。下次启动 `ReadUsageText()` 会把它当空记录 —— 使用历史全丢。
    现在写 `usage.json.tmp` 再 `FileMove(..., 1)` 原子替换，加载侧也做了「首字符必须是 `{`
    且长度 < 200KB」的校验，坏文件最多丢历史，不会白屏。

26. **页面脚本要"发射后不管"，否则会卡住消息循环**：想在 E2E 里用 `ExecuteScriptAsync(...).await()`
    等一段异步 JS 跑完，会直接死锁 —— `await` 阻塞了 AHK 的消息循环，WebView2 的事件
    （包括页面回传的 `postMessage`）就投递不进来，页面永远等不到回包。
    正确姿势是把整段异步测试写成页面里的 async IIFE，AHK 只 `ExecuteScriptAsync('void …')`
    立刻返回，结果由页面用 `{type:'log'}` 一条条回传。
    （同一类问题还坑过 `CapturePreviewAsync().await()`：截图任务永远不完成，只能被超时杀掉。）

27. **⭐ 反斜杠只在引号前面"特殊"，所以结尾的 `\` 会吃掉引号**：给 exe 传参数时，
    早期写法是每个 token 直接包一层 `"`，`\\nas\share\` 就变成 `"\\nas\share\"` ——
    Windows 的 CRT 解析规则里 `\"` 是**一个字面引号**，于是参数变成 `\\nas\share"`，
    还顺手把后面的 `"` 吞掉，下一个参数跟着黏上来：
    ```
    传  ["\\nas\share\", "a b", "C:\Windows\"]
    收  ["\\nas\share\" a", "b C:\Windows\"", …]     ← 全乱了
    ```
    `C:\Windows\`、`D:\我的项目\`、任何"以反斜杠结尾的目录"都中招，不只是 UNC。
    正确做法（MS 文档 *Parsing C++ command-line arguments*）：引号前的反斜杠数 `n` 要写成
    `2n+1`，结尾的反斜杠写成 `2n`；换个说法就是**结尾反斜杠翻倍**。
    现在 `QuoteArgv1()`（AHK）和 `quoteWin()`（前端预览）都按这个规则来，
    而且"没有空格也没有引号就干脆不加引号"，歧义直接消失。
    注意 `cmd` 和 `.bat` 走的是 cmd 自己的解析（反斜杠不转义），所以那边不受影响 —— 
    两套规则不一样，这也是它容易被忽略的原因。

28. **`cmd.exe` 不认 UNC 工作目录，但它不报错，只是默默换到 `C:\Windows` 执行**：
    `cmd /c "cd > out.txt"` 配 `workdir = \\nas\share`，`out.txt` 里写着 `C:\Windows`，
    相对路径的读写全都落到系统目录，看起来"什么都没发生"。
    `.bat` 也一样（批处理本质就是 cmd 跑的）。
    正确做法是先 `pushd "\\nas\share"`（它会临时映射一个盘符，进程退出自动释放），
    现在 `Launch()` 检测到 `workdir` 是 UNC 且目标走 cmd（`cmd` 类型、`.bat`/`.cmd`）时
    自动加这一层 —— 实测 cwd 变成 `Q:\…`，相对路径就对上了。
    普通 exe **不需要**这层：`CreateProcess` 接受 UNC 工作目录（`pushd` 反而会让路径变形）。

29. **`Loop read` 是语法错误，不是循环**：写 `NetShareEnum` 时把计数变量命名成 `read`，
    `Loop read {` 直接被判成 "Parameter #1 required" —— 整个脚本加载失败。
    AHK 里 `read` 八成撞了什么内置标识符，改名 `nRead` 就好了。
    同类坑还有变量名 `log`（撞内置 `Log()`，见踩坑 5）。

30. **`FileDelete()` 删不存在的文件会抛异常（v2.0.31）**：不是返回 0。
    写测试脚本时 `FileDelete(x)` 前面忘了 `try`，异常直接弹错误框 ——
    而脚本是在定时器线程里跑的，窗口一挂，整个 E2E 就"卡住不动"了（现象极具迷惑性：
    日志停在上一行，进程不退，也没有 stderr）。
    程序里所有 `FileDelete` 本来就包了 `try`，但写测试脚本时很容易漏。

31. **⭐ 下载二进制千万别用 `ResponseText`**：`req.ResponseText` 会按响应头/系统代码页把字节
    **解码成字符串**，再写回去就已经不是原文件了 —— 图片、压缩包、xlsx 全是坏的（而且往往
    "看起来下载成功了"）。正确姿势是拿 `req.ResponseBody`（`SafeArray(VT_UI1)`，逐字节原样），
    丢给 `ADODB.Stream`（`Type := 1` 二进制模式）再 `SaveToFile`：
    ```ahk
    st := ComObject('ADODB.Stream')
    st.Type := 1          ; adTypeBinary，默认是 2（文本），不设会按 BSTR 处理
    st.Open()
    st.Write(req.ResponseBody)
    st.SaveToFile(tmp, 2) ; 2 = adSaveCreateOverWrite
    ```
    实测用一份"包含全部 256 种字节值 + 中文"的文件验证：`cmp` 逐字节一致，才算真通。
    （另一条路 `req.ResponseStream` + `IStream::CopyTo` 也能走通，但在 v2 里要用 `ComCall`
    去开 `WinHttpRequestOption_EnableStreamingResponse`，绕远了，收益一样。）

32. **AHK 里写带引号的正则会翻车，用单引号字符串**：想在匹配 `filename="x.png"` 的正则里
    表达引号，写成 `"…filename=""([^""]*)""…"` 会被解析成"字符串结束 + 一个 `"`"，
    报 `Missing space or operator before this`。改用**单引号字符串**原样写就没事：
    ```ahk
    RegExMatch(cd, 'i)filename\s*=\s*("([^"]*)"|([^;]+))', &m)
    ```
    规律：一段文本里同时要出现 `\` 和 `"` 时，优先用单引号；只有需要反引号转义（`` `n ``）
    或拼接变量时才用双引号。

33. **下载要么"先写 `.part` 再改名"，要么别写**：直接往目标文件名上写，断线/被杀进程会留下
    一个长度不对的"完整文件"，下次 `onExists: skip` 还会把它当成已存在而跳过 —— 坏文件
    就此长期驻留。先写 `名字.part` 再 `FileMove(..., 1)`，失败就把 `.part` 删掉，
    目标文件要么是旧的、要么是完整的。

34. **`ExitApp` 别和还在跑的定时器抢**：测试脚本最后一行 `ExitApp(0)` 时，如果
    `CheckHttp` 还有 job 在处理（子进程正在写盘），偶尔会以 `0xC000041D`
    （用户回调里的异常）退出。加一句 `Sleep(600)` 让收尾跑完再退，退出码就稳定是 0 了。

35. **换行符能把测试夹具弄哑**：`tests/harness.js` 用 `"\n  }\n"` 作锚点从 `app.js` 里抽函数体，
    在 Windows 上把文件存成 CRLF 之后，锚点一个都匹配不到，报"函数未闭合 pyCall" —— 
    代码明明是对的。现在 `readSrc()` 会先把 `\r\n` 归一成 `\n` 再抽取，跟签出设置无关。
    （`core.autocrlf=true` 时 index 里存的还是 LF，所以提交不会因此产生噪音。）

36. **单实例别再用 `#SingleInstance Force`**：它是"杀掉旧进程重开"。窗口是常驻的，
    这等于每次重复启动都丢掉正在跑的 webhook/download、用户敲了一半的查询，还可能
    撞上 `usage.json` 写盘写到一半。改成 `#SingleInstance Off` + 自己 `CreateMutexW`：
    拿到锁的才是实例，其余的当客户端把请求投进去。注意拿不到锁时要把刚打开的
    **句柄关掉** —— 不关的话这个互斥体被我们自己"续着命"，旧进程退出后新进程永远等不到它消失。

37. **`SendMessage` 的 `Timeout` 参数不是"超时"**：它对 `WM_COPYDATA` 只起
    `SMTO_ABORTIFHUNG` 的作用 —— 对方线程在消息处理里慢慢跑的时候，它照样陪你等到底
    （实测设 800ms，handler 里 Sleep 5 秒，发送方等了 5 秒才回来）。所以收件箱的处理函数
    必须"只入队、立刻返回"，任何耗时动作都要靠 `SetTimer(..., -1)` 挪到队列外面做。

38. **冷启动时"回执目录"会被自己的实例删掉**：客户端先建好 `%TEMP%\quicklaunch-cli\<rid>.json`
    的路径，再去拉起实例；实例启动时执行 `DirDelete(CLI_DIR, true)` 把整个目录连根删了 ——
    于是动作照跑、回执永远写不出来，调用方只能等到 30 秒超时（现象是"命令生效了但报超时"）。
    两层修：启动时只清一天以上的陈货；写回执前先 `DirCreate` 兜底。

39. **`.cmd` 文件必须是 CRLF，而且要提防中文注释**：用 LF 结尾写出来的 `.cmd`，
    cmd 会把行读串位，`rem 注释` 里的片段被当成命令执行（报"不是内部或外部命令"）。
    另外这个脚本本体是 **GUI 程序**，批处理会等它结束 —— 所以"没有实例时"必须由
    `Run(..., 'Hide')` 甩出另一个进程，客户端自己立刻退出；否则 `ql run 记事本` 会把
    终端一直挂着。

40. **改测试夹具时留意 `String.replace` 只换第一处**：`tools/e2e.js` 靠
    `src.replace("SCRIPT_DIR '\launcher.log'", …)` 把日志改道到 `_e2e.log`；后来我在
    `ReadyWatchdog` 里又写了一处同样的路径在前头，替换就打到那一处去了 —— 日志继续写进
    `launcher.log`，而 e2e 一直报"没有生成 _e2e.log"，看起来像"程序起不来"。
    改成 `replaceAll` 才修好。同一个坑还有"InjectBootstrap 的锚点被挪走"这类。

41. **⭐ `pushd` 要占一个盘符，盘符见底时 UNC 检查会"假失败"**：UNC 工作目录靠
    `pushd "\\…"` 临时映射一个盘符来绕开「cmd 不认 UNC」。这台机器上坚果云/webdav 常年
    占着 `A/I/X/Y`，测试脚本自己漏下的临时映射再占几个，就一个空闲盘符都没有了 ——
    这时 `pushd` 失败、cmd 悄悄退回 `C:\Windows`，`B4`/`C1` 两项报 FAIL，看起来像启动器
    的 bug，其实是环境问题。`net use` 一看就明白：好几个盘符都指着同一个 `\\localhost\Users`。
    现在的处理：探针开头把 `空闲盘符=` 写进日志；跑之前记下盘符表，跑完只删「这一轮新
    冒出来且指向本次共享」的映射（用户原有的一个都不碰）；顺手把 `WinClose` 改成
    `WinWaitClose`+`WinKill` 兜底 —— 窗口不真退出，映射就不会还。

42. **测试脚本的超时别贴着实际耗时设**：`tools/unc-check.js` 原来给探针 25 秒，
    而这台机器上光 B 段几次 `Launch` 等落盘就要 30 秒开外。被 `SIGTERM` 打断时探针
    还没跑到后半段，日志里自然没有 `FAIL` —— 于是"没跑完"被当成了"全部通过"。
    现在超时给到 120 秒，并且**进程非 0 退出（含被信号杀掉）一律判失败**：
    "没有 FAIL 行"不等于"测过了"。

43. **⭐ `FileAppend(..., '*')` 在真控制台里一个字都写不出来（管道里却永远成功）**：
    `ql list` / `ql --help` 在 cmd 窗口里完全没输出，而 42 项自动化全绿 —— 因为
    `spawn` 给的 stdout 是**管道**，管道和真控制台是两种句柄，`FileAppend(x,'*','UTF-8')`
    只在管道上可靠；真控制台里它写不出去，外面又套着 `try`，错误被吞得干干净净。
    排查时最坑的是：**所有用 node spawn 跑出来的结果都看不见这个 bug**。
    验证的办法只有一个 —— 从外面把那个窗口的屏幕缓冲区读回来：
    `AttachConsole(该窗口的 pid)` → 打开 `CONOUT$` → `ReadConsoleOutputCharacterW`
    逐行读（`COORD` 是按值传的 4 字节结构，DllCall 里要按指针大小给整数，给 Buffer
    指针会直接失败、返回 0 字符，别被它骗了）。
    改法：`StdOut()` 自己 `GetStdHandle`，拿不到就 `AttachConsole(-1)` + `CONOUT$`；
    控制台按 `GetConsoleOutputCP` 转码（这台机器上 936）再 `WriteFile`，管道仍写 UTF-8。
    回归测试是 `tools/out-check.js`：`AllocConsole` 造一个真控制台，写完再把屏幕缓冲区
    读回来比对中文 —— 旧代码在这里会因为乱码/空而挂。

44. **`ExitApp` 偶尔以 `0xC0000409` 退出**：`tools/dl-check.js` 的退出码时而 0、时而
    `3221226525`（0xC0000409，快速失败），但 14 项全过。原因是探针收尾的 `ExitApp(0)`
    会走 AHK 的完整清理（释放 WebView2 那些 COM 对象），下载线程还有余温时就会撞。
    测试探针只关心日志，日志是 `FileAppend` 直写的、早就落盘了，所以改成
    `ExitProcess(0)` 确定性收尾。**真程序退出仍走 `ExitApp`**，别因为测试这么干就跟着改。

45. **⭐ AHK 的对象字面量没有 `Has()`，而在消息回调里抛异常会冻住整个脚本**：
    定时调度第一版用 `t.Has('err')` 判断"这一条是不是写错的配置"，那其实是 `Map`
    的方法。抛出来的 `This value of type "Object" has no method named "Has"` 发生在
    `OnWebMessage` 里 —— AHK 会弹一个**模态**错误框，那个框把消息循环整个卡住，
    于是页面随后连 `ready` 都发不进来，表现出来是"界面 9 秒没初始化"（用户截图里
    那个诊断框）。排查时特别容易被带偏：日志一片空白，看起来像页面没加载。
    两条教训：① 对象用 `HasOwnProp()`，`Map` 才用 `Has()`；
    ② **消息回调里一律包 try/catch**，宁可记一行日志也不能让异常弹框 ——
    现在三个 `sched-*` 消息共用一个 try，出错只写 `sched.log`。

46. **隐藏窗口，`WinExist` 默认是看不见的**：`tools/sched-check.js` 的探针要检查
    "调度有没有把窗口弹出来"，一开始 `visible` 永远是 `-1`（窗口不存在），因为没开
    `DetectHiddenWindows(true)` —— 而窗口本来就是 `g.Hide()` 的，默认搜索跳过隐藏窗口。
    另外按标题找窗口时一定要带 `ahk_pid`：本机可能还开着用户自己的实例，标题一模一样，
    找错了结论就完全不可信。
47. **⭐ `{{x}}` 是不是占位符，一度取决于"类型"而不是"你写没写"**：`{{}}` 的替换只在
    `withArgs()` 里发生，而它只被 `webhook` / `download` 调用 —— 于是同一个 `{{cmdline}}`，
    在 webhook 里是变量、在 `cmd` 里是普通字面量，**配置上完全看不出区别**，程序还一声不吭。
    实际表现就是：`type: "cmd"` 的 `target` 里写了 `{{cmdline}}`，它被原样传给了 cmd，
    `echo` 把花括号一起打印出来，看着像"程序坏了"。
    修法不是"给 args 单独加一套替换"，而是把模板的**适用面按"有没有声明 params"统一**
    （见「模板变量」一节）—— 判据必须是配置里看得见的东西，不能是内部类型分支。
48. **"静默失败"是这类坑的放大器**：同一件事有三个静默版本 —— 未声明变量被替换成空串
    （webhook）、原样留着（cmd）、根本没进替换（app）。三种都让排查变成"猜"。
    现在一律改成：能判定的直接报错（引用未声明的变量 → 拒绝执行），
    判定不了的给警告（写了 `{{x}}` 但没声明 params），**宁可吵一次，也不要悄悄跑歪**。
49. **`type: "cmd"` 已经替你套了一层 `cmd`**：`Launch()` 里是
    `cmd.exe /s /k "<target> <追加参数>"`，所以 `target` 里**不要**再写 `cmd /k xxx` ——
    那是两层 cmd，`&&` 还得写成 `^&^&` 才能活到内层（这套转义是靠嵌套凑出来的巧合）。
    另外 `/k` 跑完**不会自己关窗口、进程也不会退出**，定时任务里每跑一次就多一个常驻进程；
    要它自己结束就用 `/c`，或者命令本身以 `timeout` / `exit` 收尾。
    这两点都是"配置怎么用"的事，程序侧不做特殊处理。
50. **⭐ 空格键的语义一度被"文字判据"独占了**：进参数态只有一条路 —— 把输入串按空格切开，
    拿前一半去 `uniqueMatch()`。可这个判据**只看文字，压根不知道高亮停在哪一行**。
    搜 `cmd` 出来四条，`↑` `↓` 选到第三条再按空格：`uniqueMatch("cmd")` 精确命中的是
    **id 为 `cmd`** 的「命令提示符」，于是参数态钉死在第一条上 —— 界面上看着就是
    "一按空格，选择跳回第一行"，带参数调用第三条、第四条永远做不到（只有列表只剩一条时才正常，
    因为那时"第一条"恰好就是你要的那条，掩盖了问题）。
    修法不是给判据打补丁，而是**给它补一条选择判据**：`selTouched`（按过 `↑` `↓`）
    为真时，空格按"给高亮行填参数"解释，否则仍交回文字判据 —— 这样 `查看 ip` 这类多词搜索
    一个字的语义都没变。两个细节很关键：
    - 判断必须写在 `keydown` 里、赶在字符落进输入框之前，否则 `input` 事件会先把 `sel` 归零，
      "用户选过谁"这条信息当场就丢了（这个归零本身是对的：一打字就该按新文字重排）；
    - 顺带发现 `Tab`（切命令模式）也走 `setQuery()`，同样把 `sel` 归零，观感同样是"跳回第一条"，
      现在切完按 id 把原来那行找回来。
    还有一条容易漏的：中文输入法组字时空格是在**选候选词**，不加 `e.isComposing` 判断的话，
    打拼音时按空格会把界面拖进参数态。
51. **⭐ 拖进来的文件会把整个界面顶掉**：WebView2 的默认动作是把拖进窗口的文件当成一次
    **顶层导航**（`file:///C:/…`）—— 整个界面被换成那个文件的内容，看着就像"程序用它打开了文件"。
    页面侧救不了：`DataTransfer` 里的 `File` 只有 `name`，**没有 `path`**（Chromium 的安全设计），
    所以只能在宿主侧 `NavigationStarting` 里 `args.Cancel := 1`，把 URI 送回页面自己解。
    这里有四个反直觉的点，全是实测撞出来的：
    - **别在 AHK 里解路径**：`PathCreateFromUrlW` 把 `%E6%8B%96` 解成 `U+00E6 U+008B U+0096`
      （一个字节当一个字符），中文路径必然乱码。页面有 `new URL()` + `decodeURIComponent`，
      解 URL 本来就该归它。
    - **别把 `AllowExternalDrop` 置 false**：置成 false 之后 Chromium 拒绝一切 OLE 拖放，
      连这次导航都不会发生 —— 界面是保住了，但路径也永远拿不到。
    - **放行自己的页面不能比"解码后的路径"**：脚本目录一带中文，Chromium 会把 URI 前缀百分号编码，
      `ToFileUrl()` 拼出来的那串比不上，于是首页被自己拦掉、界面直接起不来。
      现在用两道判据：整串相等（平时走这条）+「末尾 12 个字符相等」（`i/index.html` 一定是 ASCII）。
    - **还有一条"新窗口"的路要堵**：部分情况下拖入触发的是 `NewWindowRequested` 而不是就地导航
      （WebView2Feedback #278）。本程序不需要任何弹窗，所以新窗口一律 `Handled := 1`，
      文件 URI 同样转给页面；同一次拖放两个事件都可能来，1 秒内同一个 URI 只转一次，否则路径填两遍。
    另外，被 `Cancel` 掉的那次导航**也会走到 `NavigationCompleted`**（`IsSuccess=false`），
    必须用 `dropNav` 标记跳过 —— 否则每次拖文件都会弹一个模态错误框，消息循环当场冻住。

52. **⭐ 编译后 `A_AhkPath` 指向 exe 自己，不再是解释器**：以前 webhook / download / ahk 三处
    `Run('"' A_AhkPath '" …webhook.ahk…')` 在编译版里全变成"再起一个自己"，参数都进了 `A_Args`，
    目标脚本一次都不会执行。症状是 webhook / download 统一报「请求进程异常退出」，
    看着像脚本语法坏了。实测验证方式：编一个只有 `FileAppend` 的 `target.ahk`，再用编译版
    `exe.exe /ErrorStdOut target.ahk spec.ini` 去拉它 —— `target-ran.txt` 根本不会出现，
    而 `A_Args` 里躺着 `['/ErrorStdOut', 'target.ahk', 'spec.ini']`。
    现在按用途分成两条路：HTTP 执行器并进了主脚本，编译版直接
    `QuickLaunch.exe --webhook <spec>`（见 `RunWebhook()`），**不再需要解释器**；
    只有 "ahk" 类型条目还要跑别人写的 `.ahk`，才用 `AhkInterp()` 取随包解释器。

53. **⭐ bcrypt 的属性名是 `HashDigestLength`，不是 `HashLength`**：写错不会报错，
    `BCryptGetProperty` 返回 `STATUS_NOT_SUPPORTED`，而输出缓冲区**保持上一次的旧值** ——
    于是 `hashLen` 读成了 326（对象长度），接着 `BCryptFinishHash` 报 `0xC000000D 参数无效`。
    整条链看起来像"加密算错了"，实际只是名字写错。
    **教训**：连 `DllCall` 的返回值一起判断，别只看缓冲区里的数。

54. **`FileDelete` / `FileMove` 在文件不存在时会抛异常**：测试探针里习惯性写
    `FileDelete(LOG)` 清场，文件恰好不在就抛 `Error`，而探针没有 `OnError` →
    AHK 弹出**模态**错误框 → 进程挂住、`spawnSync` 一路超时，报出来的是"探针没产出日志"，
    跟真正的原因差着十万八千里。清理语句一律 `try FileDelete(...)`。

55. **批处理 `if (...)` 块里的 `%ERRORLEVEL%` 是块开始前的旧值**：`ql.cmd` 里如果写成
    `if exist QuickLaunch.exe ( … & exit /b %ERRORLEVEL% )`，退出码永远是 0 ——
    cmd 在解析整个块时就把变量展开了。要么 `goto` 跳出去再 `exit /b`，要么开
    `enabledelayedexpansion` 用 `!ERRORLEVEL!`。现在用的是 `goto`。

56. **⭐ 子进程就用自己，但分支必须放在最前面**：`webhook.ahk` 并进主脚本之后，
    `--webhook <spec>` 这个分支的位置很关键 —— 它得在 `SetProcessDpi()`、`CliParse()`、
    单例锁、`LoadSettings()` 之前。放到后面会踩三个坑：建了个用不着的 DPI 上下文、
    子进程可能去抢单实例锁（抢不到就把自己当客户端，然后挂在那里等超时）、
    以及在没有 `config.json` 的环境里直接弹窗报错。现在它紧跟全局常量之后，
    认到参数就 `ExitApp(WebhookMain(spec))`，干净退出。

57. **展开请求头时要防"换行注入"**：`{{#env:…}}` 的值来自进程环境，里面要是带 CR/LF，
    写进 `h.txt` 就等于凭空多出一行 —— 那条会变成一个**额外的请求头**（RFC 7230 明令禁止）。
    所以展开后统一过一道 `HdrLine()`：见到换行整条拒发，而不是"悄悄清理掉"。
    同理，环境变量取不到时选择**报错**而不是给空串：空 token 换来一个 401，
    排查方向会跑到签名算法上去。

58. **测试工具“从源码里抽函数”时不能假设行尾是 LF**：`tools/hdr-check.js` 用
    `src.indexOf('\n}\n')` 定位函数结尾（“行首顶格的 `}` 只有函数结束那一个”）。
    仓库设了 `core.autocrlf=true`，检出到工作区就是 CRLF，于是这里直接抛
    「HdrExpand 没有闭合」—— 看着像源码被我改坏了，其实只是多了个 `\r`。
    修法：读进来先 `.replace(/\r\n/g, '\n')` 再抽。所有“按行首/行尾匹配”的正则都有这个隐患，
    开发机（LF）和用户机（CRLF）表现会不一样。

59. **⭐ 函数里少一行 `global`，整批排程会静默失效**：`runOnStart` 是在 `SchedEnd()` 里
    判断的，我在函数里用了 `schedBoot` 却没把它加进那行的 `global` 声明。AHK 于是把它当成
    局部变量，`if !schedBoot` 读一个没赋值的局部变量 —— 直接抛
    `This local variable has not been assigned a value`。
    要命的是这行异常被 `OnWebMessage` 的 `try` 兜住了，只往 `sched.log` 记一句
    「内部错误：…」，**排程表本身也就没装上**（`schedTasks` 停在上一批）。表现是
    runOnStart 完全不生效、所有任务都不触发，而界面看起来一切正常。
    教训：调度这类"藏在回调里、失败只写日志"的代码，改完必须真跑一次
    `tools/sched-check.js`，看 `sched.log` 里有没有 `bad  -  内部错误`。这条已经加进那个脚本
    的断言里了（它一出现就失败）。

60. **量"缩进有没有生效"不能看 `offsetLeft`**：`padding-left` 在盒子内部，改它不会动
    `offsetLeft`，所以深一层和浅一层量出来一模一样（都是 10），看着像 CSS 没生效。
    正确做法是读 `getComputedStyle(el).paddingLeft`，或者量内部第一个子元素。
    顺带一个：`.jline` 是 flex 容器，子元素的 `display: inline` 会被**块化**成 `block`，
    所以"折叠摘要有没有显示"只能比 `none` / 非 `none`，别断言等于 `inline`。

61. **`IniWrite` 写的是 UTF-16 LE（带 BOM）**：`meta.ini` 里是 `[resp]\r\nStatus=200`，
    但字节是 `FF FE [ \0 r \0 e \0 s \0 p \0 ] \0 …`。测试脚本按 `utf8` 读会全是乱码，
    `/Status=200/` 永远匹配不到 —— 看起来像"主进程没写 meta"，其实是读错了。
    `tools/wh-cli-check.js` 里改成先看 BOM 再决定 `utf16le` 还是 `utf8`。
    对比：`body.txt` 是 `FileAppend(..., 'UTF-8-RAW')`，同一个目录两种编码，别想当然。

62. **⭐ `hidden` 不能照抄 `enabled` 的过滤位置**：`enabled:false` 是在**进 `state.all` 之前**
    就剔掉的 —— 因为语义是"当它不存在"，而搜索、`ql list`、`ql run`、定时器全都读
    `state.all`，一处过滤等于处处生效，很省事。照这个位置放 `hidden` 就掉坑里了：
    `ql run` 和定时任务走的是 `window.__cli` → `cliResolve` → `state.all`，
    于是**后台维护任务会跟着一起从命令行消失** —— 界面看着一切正常，只是那些任务
    再也不跑了，`sched.log` 里一行 `fail 没找到匹配的条目`，很难联想到是"藏了一下"。
    正确做法是把过滤挪到**交互入口**这一层：`state.all` 原样保留，另算一份
    `state.vis`（`visibleOf`），只有 `sourceFor(..., interactive)` 用它。
    所以 `sourceFor` 现在有三个调用点要分清：`renderNormal` / `splitArgs` 是交互（true），
    `cliRank` 是命令行（不传）。新增"界面入口"时忘了传 true，这条就会漏到界面上；
    删掉 `state.vis` 的回退分支，测试夹具又会全部炸 —— `tests/hidden.test.js` 两边都钉住了。

63. **`file://` 的解析顺序是有讲究的，顺序错了 `%TEMP%` 就会被拼成相对路径。**
    正确顺序：剥 `file://` → 解 `%XX` → `/` 换 `\` → **展开环境变量** → 再判断绝对/相对。
    一开始把展开放在最后，`%TEMP%\q.json` 还没展开时既没有盘符也没有前导斜杠，于是被
    当成相对路径拼成了 `C://程序目录//C://Users//…//Temp//q.json` —— 报"文件不存在"，
    但面板上那条路径长得完全不像用户写的，很难一眼看出是拼接顺序的问题。
    另外 `file:///C:/x`（三斜杠）要吃掉那个多余的前导斜杠，`file://server/share/x`
    按 UNC 处理（URL 里 `//` 后面是主机名，Windows 正好用 `\\server\share` 表达）。
    `%20` 要按**字节**解再按 UTF-8 重组，逐字符解会把中文文件名拆成乱码。

64. **`FileRead` 自己会认 BOM，别手工看头几个字节。** 实测（`FileOpen(..., 'RAW')`
    这个 build 不支持，拿不到原始字节）：`FileRead(path, 'UTF-8')` 对 **UTF-16 LE 带 BOM
    的文件也能直接读对**，因为库先看 BOM 再决定怎么解码。要处理的只剩"无 BOM 的 GBK"：
    按 UTF-8 读会出来一串 `U+FFFD`（替换字符），拿它当判据再按 `CP936` 读一次，
    结果里没有 `U+FFFD` 才换 —— 这样真正含 `U+FFFD` 的 UTF-8 文件不会被误判。
    国内工具导出的 JSON 不少是 GBK，这一步不做就是满屏乱码。

65. **超限的 JSON 不能截断，只能拒读。** webhook 那套是"超过 40 万字符截断 + 提示"（`HTTP_MAX_BODY`），
    因为 HTTP 响应截一段还能看。JSON 不行：截断必然缺括号，`JSON.parse` 一定失败，
    于是退化成纯文本 —— 用户看到的是"这文件好像坏了"，而真实原因是"太大了"。
    所以 `jsonfile` 一律报错不读，报错里写清体积和上限。
    上限按格式分：`.json` / 纯文本 8MB，`.yaml` / `.toml` 2MB（现场解析，慢，见第 77 条）。

66. **页面里 `fetch('file://…')` 是走不通的。** 界面是 `wv.Navigate(ToFileUrl(UI_PATH))`
    装载的，页面自己的 origin 就是 `file://`，Chromium 默认禁止 `file://` 页面去取另一个
    `file://` 资源（各自的 opaque origin 对不上）。要放开得给 WebView2 的 environment 加
    `--allow-file-access-from-files`，那是全局放宽、影响所有页面。所以文件必须由 AHK 读了
    再经消息桥送过来 —— 顺带还能用上 AHK 那套路径解析和环境变量展开。

67. **本地文件这条链路能复用整个 JSON 面板，靠的是"回执长得一样"。**
    `jsonfile-result` 的字段刻意和 `http-result` 对齐（`ok / ms / body / error / truncated`），
    于是 `renderResult` 里的 JSON 树、`Ctrl+F`、`jsonPath` 提取、字段复制一行都没改，
    只多了 `isFile` 那几个文案分支（`FILE` 徽标、绝对路径、`已读取 · 体积 · 耗时`）——
    和 `download` 用 `isDl` 分叉是同一个套路，队形保持一致。
    另外它**不需要** webhook 那套子进程：那套存在的唯一理由是 WinHttp 是同步 COM、
    放主线程会冻住窗口；读一个文件是毫秒级的，同步读、同步回执就行。

68. **"手动刷新"要做，"自动刷新"不做。** 自动刷新得挂一个每秒比对 mtime 的定时器，
    还会让这个类型和 webhook 的行为分叉（webhook 没有这种东西）；而它的真实用途是
    "改完配置顺手看一眼"，点一下按钮完全够。代价要说清：面板里显示的是**读的那一刻**
    的磁盘内容，所以元信息那一行特意写了「读的是磁盘内容，改完点「刷新」」。
    验证"刷新真的重新读盘"不能只看按钮有没有反应 —— `tools/jsonfile-check.js` 的做法是
    页面点刷新前先往日志里写一个标记，node 侧看到就把磁盘上的文件换掉，然后断言面板里
    出现了新内容。只重画旧数据的话这条会立刻红。

69. **`FileOpen` 在文本模式下会跳过 BOM，`RawRead` 也就跟着从第 3 个字节开始读。**
    这条坑不报错、不报警，只让 base64 和摘要悄悄算错。实测：18 字节的 UTF-16 文件，
    `f := FileOpen(p, 'r')` 之后 `RawRead` 只拿到 16 字节，首字节是 `0x75`（即 `'u'`），
    因为文件指针已经被 BOM 探测挪过去了。`RawRead` 本身确实不做字符解码，但它**从当前
    指针开始读**。修法是打开后先 `f.Seek(0)`。没有这一步的话：
    `{{#filebase64:a.png}}` 会少掉 PNG 的 `89 50`，`{{#filehash:sha256:a.json}}` 的摘要
    和 `certutil` 算出来的对不上，而两者都不会报任何错。
    顺带：`IsBinaryBlob` 也因此必须先拿到 BOM —— UTF-16 文本通篇是 NUL，不看 BOM 就会被
    当成二进制拒掉，可 `FileRead` 明明是读得动的。

70. **发二进制只能靠 `Send(SAFEARRAY)`，字符串那条路必坏。**
    `WinHttpRequest.Send()` 收到 BSTR 时会按 UTF-8 编码 —— 文本没问题，二进制经过
    「字节 → 字符串 → UTF-8」这一圈就永久损坏了。要发原始字节，得给它一个
    `SafeArray(VT_UI1)`：用 `ADODB.Stream`（`Type := 1`）`LoadFromFile` 再 `Read()`，
    得到的 `ComObjArray` 直接喂给 `Send()` 即可。实测 256 字节的 `0x00..0xFF` 发出去，
    服务端收到的 SHA-256 和原文件一字节不差。

71. **multipart 在主进程拼、交给子进程按二进制发。** 看着绕，但两边各做了一件只有它能做的事：
    主进程手上有展开后的模板值和解析好的绝对路径（`FileTargetPath` 的规则一大套），子进程
    手上有能发字节的 WinHttp 调用。中间传「文件清单」反而更麻烦 —— `spec.ini` 放不下嵌套
    结构，字段值里还可能带 tab 和换行。所以主进程直接把整包拼成一个文件写到 `b.bin`，
    spec 里只多一个 `BodyKind=binary`，子进程读到它就换 `ADODB` 那条路。

72. **文件内容不能再过一遍模板展开。** `HdrExpand` 是循环展开的（为了 `{{#hmac:demo:{ts}}}`
    这种嵌套），如果 `{{#file:x.md}}` 读出来的内容里带 `{{#`，第二轮就会把文件内容当模板再算
    一遍 —— 传一个 Handlebars / Vue 模板文件当请求体，内容当场变形。做法是给 file 系列的
    返回值打 `nore` 标记，展开时把内容里的 `{{#` 换成「私用区哨兵 + `{#`」，出函数前再还原。
    **哨兵只能替掉第一个大括号**：替两个的话还原时只能还原出一个，`{{#each` 会变成 `{#each`
    （这个 bug 是断言抓出来的，肉眼看日志只以为少了个字符）。

73. **二进制文件进文本模板必须拒发，不能"尽力而为"。** `FileRead(path, 'UTF-8')` 对 PNG
    会把非法字节变成 `U+FFFD`，再编码回去就不是原文件了 —— 而请求照样可能返回 200，
    用户以为传上去了。所以 `HdrFile` 读完字节先扫一遍 NUL（`msvcrt\memchr`，200 万字节
    也就零点几毫秒，AHK 自己循环要慢一个数量级），命中就报错并提示改用 `{{#filebase64:}}`
    或 multipart。UTF-16 文本例外，按 BOM 放行。

74. **`{{#file:…}}` 默认裁尾部换行，`{{#file-raw:…}}` 才保留。**
    `token.txt` 里存一个 Bearer token，`printf` 也好、记事本也好，末尾那一个 `
` 几乎
    跑不掉。不裁的话 `Authorization: Bearer {{#file:token.txt}}` 就会被 `HdrLine` 的
    换行检查拒发，而报错信息是「展开后出现换行」—— 完全指不到那个换行是文件带来的。
    裁的是 `
` 而不是空格：文件末尾的空格有时是有意义的。

75. **YAML / TOML 能接进同一套树，靠的是"解析完都是普通对象"。** 但解析器交出来的
    不是纯 JSON 值，直接丢给 `jsonRows` 会出两类事：
    TOML 的日期是 `Date`，`jsonRows` 把它当对象、`Object.keys()` 为空 → 画成 `{ }`；
    YAML 的锚点能造出**真正的循环引用**（`a: &x {self: *x}`），而 `jsonRows` 是纯递归、
    没设防（`JSON.parse` 永远不产生环，所以以前不需要），会直接爆栈。
    所以在 `analyzeResult` 里加了一层 `plainData` 规范化，把两者都变成纯值再进渲染。
    判类型用 `Object.prototype.toString` 而不是 `instanceof`：解析器和页面若不在同一个
    realm，`instanceof Date` 全线返回 false —— 失败是静默的（写用例时就先撞上了这个）。

76. **循环引用用"递归栈"判，不用全局 seen 集合。** 同一个锚点被引用两次是合法的
    （`a: &x {...}` + `b: *x`，应该各自展开成两份），只有自己嵌自己才算环。
    全局 seen 会把前者误判成环、显示成「（循环引用）」，那是另一个方向的错。

77. **上限按格式分，是因为解析耗时差两个数量级。** 本机实测同一份 8MB 文档：
    `JSON.parse` 6ms，js-yaml 1156ms，smol-toml 874ms。这个解析是同步的，
    放主线程就是界面僵住一秒多。所以 `.yaml` / `.toml` 单独限 2MB（实测 335ms / 209ms），
    `.json` 和纯文本保持 8MB。判据只有扩展名，**不看内容**：YAML 几乎能把任何文本
    解析成"一个标量"，盲试会把纯文本文件当成"只有一个字符串的 YAML"。

78. **两个解析器是静态文件，不是依赖。** `ui/vendor/` 下两个文件由 `<script>` 直接加载，
    项目里没有 `package.json`、没有 `node_modules`、没有构建步骤（和 `ui/pinyin.js` 一致）。
    js-yaml 官方就有 UMD 产物，原样可用；smol-toml 的 `dist/index.cjs` 是**零 `require`**
    的单文件，外面包一层 IIFE 垫片（给个 `module`/`exports`）就能当普通脚本跑。
    升级时按同样方式重做：

    ```sh
    npm pack js-yaml@<版本> smol-toml@<版本>     # 解包取 dist 里的文件
    # js-yaml：取 dist/browser/js-yaml.umd.min.js，补许可头、删末尾 sourceMappingURL 注释
    # smol-toml：取 dist/index.cjs，包进 IIFE，末尾挂 window.smolToml = module.exports
    ```

    换完跑一遍 `node tests/config-format.test.js`（39 条）和 `node tools/jsonfile-check.js`
    （67 项）—— 前者用的就是 `ui/vendor` 下的这两个真文件，版本换了它会先知道。

79. **WinHttp 没有绑定源 IP 的接口，所以补的是"按需切通道"而不是全量替换。**
    `WinHttpRequest` 的选项表和 `WinHttpSetOption` 都没有本地地址绑定项，libcurl 有 `CURLOPT_INTERFACE`。
    但整条链路换成 libcurl 会让"不带 DLL 也能用"的旧分发出问题，也会悄悄改掉默认行为（代理来源、TLS 栈）。
    所以只在 `[req] BindIp` 非空时走 libcurl（DllCall 调官方 DLL，不起 `curl.exe` 子进程），
    `BindIp` 为空时原 WinHttp 分支一字未动；缺 DLL 只在带 `bindIp` 的条目上报错，不会退回 WinHttp 直连
    （那样发出的源地址就是错的，用户还以为绑成功了）。

80. **libcurl 的默认头和 WinHttp 不一样，不压就会平白多发几个头。**
    libcurl 自动加 `Accept: */*`、POST 自动带 `Content-Type: application/x-www-form-urlencoded`、
    大一点的请求体自动加 `Expect: 100-continue`；服务端看到的请求跟 WinHttp 那套对不上。
    做法是用户没写这些头时，主动塞一个**空值头**（`Accept:` / `Content-Type:` / `Expect:`）把自动值盖掉。
    响应头用 `HeaderFunction` 收集，每遇到新的一行 `HTTP/`（重定向或 100 Continue）就清空，
    只留最后一段 —— `Content-Disposition` 必须从最后一段取，否则会拿到 302 那跳的文件名。
    另外 curl 通道的响应先原样写进 `outDir\resp.bin`，webhook 再按 UTF-8 读、download 直接移进保存流程，
    两条通道的 `onExists` / 备份 / `.part` 语义因此完全共用（保存逻辑抽成了 Prep/Commit/FromFile）。

81. **AHK v2 的 DllCall 返回类型写在参数末尾，x64 下没有 `CDecl` 前缀这回事。**
    写成 `DllCall(p, "CDecl Int", "Int", 3)` 会直接报 `Invalid return type`；
    正确写法是 `DllCall(p, 'int', 3, 'int')`，`curl_easy_setopt` 这种变参函数也是
    `DllCall(pSetopt, 'ptr', eh, 'int', opt, 'ptr', ptr, 'int')`。字符串参数必须传 UTF-8 的
    `Buffer` 指针（DllCall 自己的 `str` 类型是 UTF-16）；回调用 `CallbackCreate(fn, 'F C', 4)`，
    签名是 `(ptr, size, nmemb, userdata)`，返回实际处理的字节数；写文件用 `FileOpen(..., 'w')` +
    `RawWrite(Buffer)`，要用 `FileAppend` 记日志（`File` 对象没有 `Flush`）。

82. **`CURLOPT_RESOLVE` 要的是 "host:port:数值地址" 列表，而且不匹配的条目会被静默忽略。**
    IPv6 地址必须写成 `[addr]`（不然冒号会被当成 host/port 分隔符）；`resolve` 文件里每行一条，
    统一由前端归一成 `host:port:地址` 再写进 `[req] ResolveFile`。最坑的是写错 `host:port`
    时 libcurl 不报错、照常走 DNS —— 看起来"映射没生效"却找不到原因，所以 `CurlFetch` 解析完
    会核对 URL 的 host + 默认端口，没一条对得上就直接报 `resolve 里没有匹配目标主机的条目`。
    另外 curl 通道会读环境变量代理：机器上设了 `http_proxy` 时，`resolve` 映射到内网的假域名
    也会被代理接管（返回 502 之类），测试脚本和排查时先把代理变量清掉或加进 `no_proxy`。

83. **行尾问题靠 `.gitattributes` 钉死，不靠每个人的 `core.autocrlf`。**
    仓库里的文本统一 `eol=lf`、`.bat`/`.cmd` 用 `eol=crlf`、二进制按 `binary` 处理；
    不然 Windows 上 `core.autocrlf=true` 会不断把工作区文件改成 CRLF，`git status` 报一堆
    没改过的文件、提交里混进整文件行尾 diff。加了属性后用 `git add --renormalize .` 过一次
    索引即可（`run.bat` 这种原来以 CRLF 入库的文件会被归一成 LF 存储、签出仍是 CRLF）。

---

## 六、命令行（`ql`）

界面上能做的事，命令行也能做 —— 而且更省事：它不打开窗口，直接由已经在跑的那个实例执行。

```
ql                          打开 / 唤醒启动器
ql <查询>                   打开并预填查询（语法和搜索框完全一样：>命令  @分组  拼音）
ql search <查询>            同上，显式写法（想搜 "run" 这个词时用它）
ql list <查询>              列出匹配的条目：id、名称、类型（制表符分隔）
ql run <id|名称|查询> [选项]  直接执行条目
```

`ql` 就是项目目录里的 `ql.cmd`。把它所在的目录加进 `PATH`，或者直接用全路径调用都行。

输出直接打到当前控制台，可以直接看，也可以 `> out.txt` 重定向或管道给别的程序：
控制台里按控制台代码页转换（中文不乱码），被重定向时写 UTF-8。

### 选项

| 选项 | 作用 |
|---|---|
| `--args "<原文>"`（`-a`） | 直接给出运行时参数，等同于在参数态里敲完再回车 |
| `-- <原文>` | `--` 之后的全部内容原样作为参数，不用给整串套引号（含空白的词要自己带引号） |
| `--show` | 执行时把启动器窗口显示出来（默认不显示） |
| `--wait` | 等执行结束，把结果打到 stdout，退出码反映成败 |
| `--json` | 结果以 JSON 输出（配合 `--wait` / `list`） |
| `--timeout <毫秒>` | 等待上限，默认 30000 |
| `--first` | 有多个候选时直接取最高分那条，不报歧义 |
| `--ephemeral` | 如果为了这次命令才拉起实例，处理完就退出，不在后台常驻 |
| `--hide` / `--no-show` | 强制不露窗启动（客户端冷启动时会自动带上，一般不用手写） |
| `--replace` | 启动时最多等 3 秒让旧实例退场（旧实例正在退出时能顺利接手）；等不到仍按「唤醒旧实例」处理 |
| `--help`（`-h` / `/?`） | 打印用法后退出 |

### 窗口什么时候会露出来

| 命令 | 窗口 |
|---|---|
| `ql` / `ql <查询>` / `ql search <查询>` | **显示** —— 人的目的是看结果 |
| `ql list` | 不显示 —— 结果走 stdout，给脚本用的 |
| `ql run …` | 不显示（加 `--show` 才显示）—— 外部程序调它时不该弹窗 |
| `ql run …` 且窗口本来就开着 | 保持原样，**不会**把它藏掉 |

后台执行不影响功能：`webhook` 的网络请求、`download` 的落盘都在隐藏状态下照常完成
（`tools/cli-check.js` 逐字节校验过下载结果），所以不需要为了"能跑通"强行露窗。

不带任何参数的 `ql` 还看 `launcher.ini` 的 `ShowOnStart`（默认 `1`）；`--show` / `--hide`
可以临时覆盖它。带查询时（`ql <查询>`）一定显示 —— 命令的目的就是看结果。

### 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 没找到匹配的条目 |
| 2 | 有歧义（会同时列出候选） |
| 3 | 缺必填参数 |
| 4 | 执行失败（目标不存在、webhook 报错……） |
| 5 | 实例无响应 / 权限不同 / 等待超时 |
| 6 | 用法错误（会附上用法说明） |

### 例子

```bat
ql 记事本                         :: 打开窗口并预填"记事本"
ql ">ip"                          :: 命令模式（cmd 里 > 是重定向，必须加引号）
ql list 下载 --json               :: 看看有哪些下载类条目
ql run notepad --wait             :: 执行，等它结束再返回
ql run "查 IP 归属地" --args "8.8.8.8" --wait --json
ql run 备份 --ephemeral --wait    :: 跑完不留后台进程（适合计划任务）
ql run 记事本 --show              :: 顺便把窗口显示出来
ql run marker --wait -- C:/a b\c.txt "D:/带 空格/x.txt"
```

### 它是怎么工作的

命令行进程**只做三件事**：解析参数、把请求投递给正在跑的实例、按需等回执。真正的执行
（评分匹配、参数分配、模板替换、拼 URL、起进程）全在页面里的 JS 完成 —— 同一份逻辑，
不维护两套。

- **单实例**：不再用 `#SingleInstance Force`（那会"杀掉旧进程重开"，正在跑的请求、
  敲了一半的查询全丢）。改成自己拿一个命名互斥体（`Local\QuickLaunch-<脚本目录哈希>`），
  拿到的才是实例，其余一律当客户端。
- **投递**：实例额外有一个 1×1 的隐藏窗口当"收件箱"，客户端用 `WM_COPYDATA` 把 JSON
  请求塞进去。收件箱的处理函数只入队就返回 —— `SendMessage` 是同步的，处理函数里做任何
  耗时的事都会把客户端一起卡住（实测 `Timeout` 参数对这种"正在处理"不生效）。
- **回执**：`--wait` 时请求里带一个临时文件路径，实例执行完写 JSON 进去，客户端轮询读取。
- **冷启动**：没有实例时，客户端拉起一个隐藏实例（`--hide`），等它的收件箱出现再投递。
- 双击 `run.bat` 现在等于"唤醒已有实例"，不再重启进程。

耗时参考（本机实测）：暖启动约 **150–200ms**；冷启动要先把 WebView2 拉起来，约 **2.5–3s**。

### 几个必须知道的点

- **不带 `--wait` 拿不到结果**：投递完就返回 0，"没找到条目"这类错误也看不到。
  脚本里请一律加 `--wait`。
- **权限**：如果常驻实例是以管理员身份运行的，普通权限的 `ql` 发过去的消息会被系统
  拦掉（UIPI），此时会明确报错退出码 5，不会偷偷再起一个实例。
- **`--show` 和 `--wait` 同时用**，且这次是冷启动时，进程会在打印结果后退出，窗口也跟着关。
  想边看面板边要退出码，先 `ql` 把实例唤起来再执行。
- 隐藏执行照样要 WebView2 起来，所以它不是一个"零依赖的一次性命令"。
- **停用的条目光学不存在**：`"enabled": false` 的条目 `ql list` 列不出来、`ql run`
  报"没找到匹配的条目"（退出码 1），`--first` 也不会把它捞出来。外部脚本要按退出码
  判断的时候，这一点和"配置写错 id"的表现完全一样 —— 见「停用条目（`enabled`）」。
- **隐藏的条目命令行照旧能调**：`"hidden": true` 只影响界面，`ql list` / `ql run`
  完全不受影响（`list --json` 里会带 `"hidden": true` 标明身份）。后台维护任务
  适合这么放 —— 见「隐藏条目（`hidden`）」。

---

## 七、定时调度

`config.json` 里配了 `schedules`，启动器就会在后台按点执行条目 —— 效果等同于
`ql run <条目>`，只是不用有人敲命令。

**没配这个字段就一条任务都没有**，行为和以前完全一样（连 `sched.log` 都不会生成）。
界面上没有对应的入口，所有交互都在配置文件里。

### 配置

```json
"schedules": [
  { "id": "morning-ip", "run": "http-ip", "at": "09:30", "days": ["mon","tue","wed","thu","fri"] },
  { "id": "sync-cfg",   "run": "pull-config", "every": "6h", "runOnStart": true },
  { "id": "evening",    "run": "http-github", "at": ["18:00", "22:00"] }
]
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `run` | 是 | 要执行的条目：id / 名称 / 关键词都行，语义和 `ql run` 完全一样（含 `>`、`@` 语法和参数分配） |
| `args` | 否 | 运行时参数，等同 `ql run <run> --args "…"` |
| `at` | 二选一 | `"HH:MM"` 或 `"HH:MM:SS"`（时、分可以只写一位，`9:30` 认）；也可以写成数组，表示一天跑多次 |
| `days` | 否 | 只在 `at` 模式下有效。省略 = 每天；`["mon","fri"]`；或 `"weekdays"`（工作日）/ `"weekend"`（周末） |
| `every` | 二选一 | `"30s"` / `"15m"` / `"2h"`，最短 30 秒、最长 30 天，从程序启动那一刻起算。也认纯数字（按秒）和 `"30秒"` / `"2小时"` |
| `runOnStart` | 否 | 写 `true`：启动器一启动就先跑一次，然后照常按 `at` / `every` 排程 |
| `id` | 否 | 日志里显示的名字；省略就用 `run` |
| `enabled` | 否 | 写 `false` 就临时停用（不装、也不报错） |
| `first` | 否 | 默认 `true`：多个条目都能匹配时取最高分那条；写 `false` 则要求唯一命中，歧义就算失败 |

`at` 和 `every` **必须二选一**；`days` 只跟 `at` 搭。写错的那一条只跳过自己，
原因写进 `sched.log`，不影响别的任务。

> 项目自带的 `config.json` 里那三条示例都写着 `"enabled": false`，是**故意**的：
> 想启用就把那一行删掉。别让人拷一份配置就莫名多了几个后台请求。

### `runOnStart`：启动就跑一次

有些任务的意义就在于"开机之后马上有一次"——同步配置、报一次到、刷新缓存。
加 `"runOnStart": true` 即可：

```json
{ "id": "sync-cfg", "run": "pull-config", "every": "6h", "runOnStart": true }
```

三条容易踩的细节：

- **只认布尔 `true`**。写 `"true"` 这个字符串、写 `1`，都不算 —— 免得把 `"false"` 也当成真值；
- **只在本次进程第一次装载配置时跑**。之后「重载配置」不会再来一遍，否则你改一行配置
  就把所有开机任务重跑一次；想再触发就重启启动器；
- 跑完会**把 `every` 的下次时刻从"现在"重新算**。否则"启动跑了，两分钟后又按原计划跑一次"，
  间隔短得像出错。`at` 任务不受影响（重算会把它推到下一个时刻，本该在 09:00 那次就丢了）。

延时约 1 秒才执行：那是给首屏渲染让路，启动瞬间就跑 webhook 会和界面抢那一下。

### 两种调度模式

- **`at` + `days`**：固定时刻。`"09:30"` 是每天（或在 `days` 指定的那几天）的这个点；
  写成数组 `["09:30","18:00"]` 就是一天跑两次。
- **`every`**：固定间隔。锚点是**上一次的计划时刻**，不是执行完成的时刻，所以一个
  要跑 20 秒的请求不会把节奏越拖越长。

没有做 cron 表达式，也没有「每月 1 号」这类规则 —— 真需要更复杂的调度，把它交给
Windows 计划任务或别的工具，让它们调 `ql run <条目>` 就行（这也是命令行那套存在的意义）。

### 行为约定

| 场景 | 行为 |
|---|---|
| 错过（关机 / 休眠 / 程序没在跑） | **不补跑**。下次时刻永远严格大于当前时间；晚了 90 秒以上只记一行 `miss` |
| 执行失败 | **不重试**，记一行 `fail` |
| 到点时上一条还没跑完 | 跳过本次，记一行 `skip` |
| 启动器刚启动 | 只有写了 `runOnStart: true` 的任务会先跑一次，记一行 `boot`；其余等自己的时刻 |
| 窗口 | 一律不显示、不抢焦点；也不会把你正开着的窗口藏起来 |
| 结果面板 | 不写。否则你下次开窗会看到上次定时任务的结果盖在界面上 |
| 使用频率 | 不计。否则每天自动跑的任务会把搜索排序顶到最前面 |
| 系统时间被改 | 不特殊处理（每分钟会重算一次，最多影响一次触发） |
| 同时到点 | 排队串行执行（和命令行共用同一条队列） |

到点精度在 1 秒以内：排的是**一次性精确定时**，另外每 60 秒兜底重算一次
（用来接住休眠唤醒和系统时间跳变）。整个机制只有一个 AHK 定时器，不占资源。

### 日志

`sched.log` 在程序目录，一行一条，纯文本，可以直接 `tail`：

```
2026-11-02 08:00:00  plan  morning-ip  工作日 09:30,18:00，下次 11-03 09:30:00
2026-11-02 08:00:01  boot  sync-cfg    启动时执行一次
2026-11-02 09:30:00  ok    morning-ip  已启动：查公网 IP
2026-11-02 15:36:25  ok    sync-cfg    已下载：config.json
2026-11-02 21:00:03  fail  sync-cfg    下载失败：HTTP 404
2026-11-02 21:30:00  skip  evening     上一次还没结束，本次跳过
2026-11-02 22:00:00  miss  evening     晚了 5400 秒才处理（休眠或程序没在跑），本次不补
2026-11-02 22:10:00  bad   weekend     at 与 every 只能写一个（已跳过）
```

`plan` 是每次装载配置时打的（程序启动、重新加载配置），核对"装了哪些、下次什么时候"
看它就够。`boot` 只出现在写了 `runOnStart` 的任务上，和按时刻触发的 `ok` 分开记，
一眼能看出这次是"开机跑的还是到点跑的"。超过 512 KB 会轮转成 `sched.log.1`，只留一份。

### 它是怎么工作的

配置由**页面**解析（`JSON.parse` 在那边，校验和展开也在那边），逐条 `postMessage`
给 AHK；AHK 排程、到点触发，触发时把一条 `cli` 请求塞进现有的命令行队列，
由页面的 `window.__cli` 走和 `ql run` 完全相同的那条执行路径。

定时器放 AHK 而不是页面里，是因为窗口平时是藏着的 —— Chromium 对隐藏页面的
`setTimeout` / `setInterval` 会做后台节流（不可见久了能降到一分钟一次甚至更稀），
靠页面计时根本不准。AHK 的 `SetTimer` 是 Win32 定时器，藏不藏窗口都一样。

---

## 八、已知限制

- 设备指纹不是唯一 ID：`{{@fp}}` 只认「设备 + 浏览器引擎族」，同型号办公机可能算出同一个值；
  换分辨率 / 时区 / 硬件都会变，而改缩放、挪任务栏不会。`{{#machine}}` 在 NVMe 机器上会从
  硬盘序列号降级到 PNP 实例路径（多数 NVMe 控制器不吐真实 SN）。要更强区分度就得加
  canvas / WebGL 那类信号，代价是 Edge 一升级就漂 —— 那是刻意不做的取舍。
- 没有做窗口动画（缩放/淡入），AHK 侧做需要额外 DWM 调用。
- 没有做「托盘图标左键 / 双击」快捷行为（AHK 不暴露托盘点击回调），只能走菜单。
- 图标按 32×32 提取，4K 屏上放大到 30px 显示会略糊。
- UWP 应用（如计算器）没有 exe 路径，只能用 `ms-xxx:` 协议启动，拿不到真实图标。
- 拼音表只覆盖 GB2312 6763 个常用字，生僻字（如 `燚`）没有拼音，只按字面匹配；
  多音字取第一个读音，`重庆` 的 `重` 会被当作 `zhong`（搜 `cq`/`chongqing` 打不出来）。
- 补全只在**参数态**生效：`Tab` 补目录、`→` 补历史。搜索框里没有"边打边补全条目名"。
- 空格是"带参数"和"多词搜索分隔符"共用的一个键，消歧靠"选择有没有被你挪过"。
  所以刚按 `↑` `↓` 选了某行、又想继续敲多词搜索时，空格的第一次会被当成"进参数态"——
  按 `Esc` 退出来接着打就行（一打字标记就清了，不会再抢）。
- 拖文件进来只填**一个**路径（导航只带一个 URI，多选等于没有）；而且只对"浏览器会渲染"的
  类型有效（`.txt` / 图片 / `.pdf` …）。`.exe` / `.zip` 这类 WebView2 会当**下载**处理、不走导航，
  也就拿不到路径 —— 这是机制限制，不是没做。
- 目录补全不展开 `~`、不解析 `%ENV%`，也不按扩展名过滤；一次最多列 120 条（目录 80 + 文件 40）。
- 使用频率的加成上限只有 8%（刻意压的），所以它是"同级微调"而不是"越用越靠前"的强排序；
  真正决定顺序的还是匹配档位。
- 频率统计以"启动成功"为准，`app` 类型被杀掉/秒退也算一次；没有做失败回滚。
- webhook 只处理**文本**响应：二进制（图片/文件）会被当作文本读，得到乱码。要下文件请用 `download` 类型。
- webhook 响应超过 **40 万个字符**（`HTTP_MAX_BODY`）会被截断（面板会标「响应过大已截断」）。
  按字符算，不是按字节：纯 ASCII 约 400KB，中文正文（3 字节/字）能到 1.2MB 左右。
  回调不受这条影响：`_ql_callback` 是在截断**之前**从完整正文里切的。
- 回调只看响应**根对象第一层**，深层同名字段一律不触发（既是防撞也是防误伤）。
- 回调 `run` 的 `args` 是文本形式：值里带引号就拼不回去（`splitQuoted` 没有转义），
  这种值请走 `params`。响应正文超过 40 万字符被截断时，`{{body.…}}` 也可能取不到。
- 回调提示框：`custom` 那套是**非模态**的，不挡主窗口操作，也不阻塞后续代码；`native`
  那套是**模态**的，关掉之前队列里后面的消息都得等着（串行本来就是想要的效果，但别指望
  它能和后面的动作并行）。两边都别拿"框关没关"当时序，动作顺序看 `actions` 的排列。
- 防环只管"回调链"内部：回调跑起的 cmd 如果自己再 `ql run …`，那是另一个进程发起的新请求，
  链信息带不过去，任何进程内方案都拦不住 —— 别把脚本写成环。
- 单跑 `ql --webhook spec.ini` **不执行回调**（那个进程只发一次请求、写完 meta.ini 就退出）。
- `{{#file:…}}` 和 `multipart` 都是**整个文件读进内存**，所以只适合小文件：
  模板内联上限 2MB，multipart 单文件 8MB。超了直接报错，不截断、不分片、没有进度条。
- multipart 的文件名按 UTF-8 原文写进 `Content-Disposition`，没走 RFC 5987 的
  `filename*=UTF-8''…`。主流服务端（含国内各家 OSS/图床）都认，但严格按 RFC 实现的老服务端
  可能把中文名显示成乱码 —— 文件本身不受影响。
- `{{#file:路径}}` 里的路径**不能带裸花括号** —— 模板正则的参数部分只允许一对单层 `{…}`。
  Windows 路径里几乎不可能出现，真碰上了就把文件挪个位置。
- `download` 是**最小实现**：整个响应一次性读进内存，所以只适合小文件（几 MB 以内）。
  没有断点续传、没有分片、没有完整性校验（不比对 `Content-Length` 之外的哈希）、没有进度条，
  也**不能中途取消**（Esc 只关面板，进程会跑到超时）。
- `download` 只发 `GET`，不带请求体；`headers` 会照传（内网要 token 的下载直接写 `X-Token: …`）。
  需要 POST 才能拿到文件的接口，请改用 `webhook`。
- `download` 把光标留给「保存路径」这一层：路径存在性、写权限的问题只会得到一句错误提示，
  不会自动换目录；`%VAR%` 只展开一层环境变量，不解析 `~`。
- 每个请求起一个子进程，没有连接复用；高频连续点会有点开销（单次约 30~80ms 启动成本）。
- `jsonfile` 一次把整个文件读进内存，`.json` / 纯文本上限 8MB、`.yaml` / `.toml` 上限 2MB，
  超了直接报错（不截断，见踩坑 65 和 77）；
  也**没有**流式解析，所以"几百 MB 的 JSON 只想取一个字段"这种场景它做不了。
- `jsonfile` 不做自动刷新：面板里是**读的那一刻**的磁盘内容，改完要手动点「刷新」。
- `jsonfile` 只读、不写、不监控；路径来自你自己的 `config.json`，它不会去猜别的位置。
- YAML 按 **YAML 1.2** 解析：`yes` / `no` / `on` / `off` 是字符串，不是布尔
  （1.1 的习惯写法在这里不会变成 `true`）；自定义标签（`!Foo`）会报 unknown tag，
  这也是安全边界 —— `!!js/function` 之类不会被执行。
- YAML 的**复杂键**（用 `?` 声明的非标量键）会被 `String()` 化，和 JSON 一样只保留字符串形式；
  同一个锚点被引用两次会展开成两份独立副本（不是共享引用），这是"规范化"的代价，显示上更好读。
- 运行时参数只做"空白切分 + 引号"，不解析 `%VAR%`、管道、通配符。
  `app` / `ahk` 的每个参数按需加引号（含空白或引号才加），所以 `cmd.exe` 这类 shell 语义请用 `cmd` 类型条目（原样拼接）。
- 模板 `{{x}}` 只是**整词替换**，没有表达式：不支持默认值表达式、条件、切片、函数，
  变量名只认 `[\w.-]`（字母数字下划线点横线），中文变量名不行。
  自动补引号也只覆盖 `app` / `ahk` 的 `args` 里"独占一个位置"的变量；
  嵌在别的字符中间（`--dir={{d}}`）按原样拼，这是有意的 —— 猜错了会改坏参数结构。
- `{{#…}}` 只在请求头（`webhook` / `download` 都算）和 `webhook` 的 `body` 里展开（`{{#file:…}}` 的
  路径也算一处）；`webhook` 的 `target` / `query` / `multipart` 里写了都不生效，会原样发出去
  （`query` 还会被百分号编码），别指望它在那里变成时间戳。
- `{{#…}}` 动态值只做"算一个字符串"：摘要 / Base64 / HMAC 之外没有加密与公钥签名
  （AES、RSA、JWT 组装这类需要额外实现，可以按需再加）；`SIG_KEYS` 是源码里的明文表，
  防的是"翻配置的人"，不是逆向（见「九」限制 2）。
- `{{#date}}` / `{{#time}}` / `{{#utc}}` 只输出**本机/UTC 时刻**，不做「加一天」「本月第一天」
  这类运算；`MMM` 这些名称随系统语言，同一份配置在中文和英文系统上算出来的字符串不同
  （数值 token 不受影响）。
- **UNC 路径**：只有 `workdir` 是 UNC 时才需要特殊照顾（已自动 `pushd`），但共享掉线时
  `FileExist` 会阻塞约 2 秒才失败；首次访问共享的冷启动也可能要好几秒（系统 SMB + 杀软扫描）。
  补全 `\\服务器` 只列共享，**不列网络上的服务器名**（那要靠"浏览网络"，会慢且可能弹框）。
- `hidden` 没有"临时显示"的开关：界面上看不到、也搜不到，只能 `ql run <id>` 手动跑一次，
  或者改配置再重载。想"平时藏、偶尔挑一条点一下"，目前没有这个中间态。
- 参数态一次只能运行一条，不能批量（要做批量得先在 `cmd` 里写循环）。
- 命令行同一时刻只处理一条请求，后面的排队（本来就是一条一条来的场景，没做并发）。
- 命令行没有 `--timeout` 之外的超时控制；`--wait` 到期就放弃，已经发出去的请求不会取消。
- 命令行不做参数补全和交互（`Tab`/`→` 那套只在窗口里有）。
- 命令行输出需要"有控制台可写"：从 `cmd` / 终端里跑没问题；被没有控制台的宿主（某些服务、
  IDE 的任务面板）直接拉起时，打印会静默丢掉，只能靠退出码判断成败（`--json` 也救不了）。
- 服务/计划任务里以"不登录也运行"方式调用时没有交互桌面，WebView2 起不来，命令行也会失败。
- 请求只能同步等待，没有"取消请求"按钮（Esc 只是关面板，进程会跑到超时）。
- `WinHttp` 走**系统代理设置**（IE/系统级代理），没有单独的代理配置项。代理只在浏览器里生效、
  系统代理没开时，工具这边会直连并失败；需要的话在 `launcher.ini` 里加代理注入属于后续迭代。
- 走 libcurl 通道的条目（写了 `bindIp` / `resolve` 的 webhook / download）**不继承系统代理**，只认环境变量
  `http_proxy` / `https_proxy` / `all_proxy` / `no_proxy`；要代理就在启动环境里设好这些变量。
  同一份配置里两种入口的代理来源不同（WinHttp = 系统代理，curl = 环境变量），排查代理问题时先看条目走的是哪条通道。
  `resolve` 映射的目标同样受此影响：环境里设了 `http_proxy` 时，假域名请求会交给代理而不是直连映射 IP，
  除非把它写进 `no_proxy`。
- libcurl 通道需要 `lib\libcurl-x64.dll`（随仓库/发行包提供，官方 8.24.0 x64 构建）；缺失时带 `bindIp` / `resolve` 的条目
  直接报错，不会悄悄退回 WinHttp 直连。只有 x64 版，32 位宿主用不了。
- `bindIp` 与 `resolve` 在 Windows 上只接受 IP 字面量（`192.168.1.3` / `fe80::1` 这类），不认网卡名或主机名（Windows 版 libcurl 的限制）。
- `resolve` 只支持 http(s) 目标；`host:port` 必须与 `target` 完全对上（含默认端口 443/80），
  多写的其它条目不会报错但只对重定向后的主机有意义。一条 `host:port` 只接受一个地址（不支持 curl 那种逗号多地址回退）。
- **定时调度只在程序运行时有效**：退出启动器（托盘 → 退出）就没有任何定时任务了。
  要"开机就跑"，把 `run.bat` 放进启动项 —— 这属于用户自己的开机自启配置，程序不代劳。
- 调度**不补跑、不重试**：关机/休眠期间错过的时刻直接作废，下次从当前时间往后算
  （晚了 90 秒以上只记一行 `miss`）。程序每天 09:31 才开机，09:30 那条当天就是不跑。
- 调度精度是秒级但**不保证准时到毫秒**：排的是一次性定时 + 60 秒兜底，正常误差 1 秒以内；
  机器睡眠唤醒后可能延后几十秒，超过 90 秒就按"错过"处理。
- 调度依赖页面（WebView2）至少初始化成功：页面加载失败时没有排程表，
  什么都不会执行（这种情况下主程序本身也已经不可用了）。
- 同一时刻只跑一条（和命令行共用队列）：一条 `download` 跑 30 秒，后面的定时任务就晚 30 秒。
- 没有「立即执行一次」「暂停到明天」这类手动操作，也不统计成功率；要停某条任务就改
  `enabled: false` 再重新加载配置。

## 九、编译成 exe（可选）

脚本版和编译版**可以同时存在**：命令行参数、界面行为、`config.json` 完全一致，选哪个只影响分发方式。

| | 脚本版（`launcher.ahk`） | 编译版（`QuickLaunch.exe`） |
|---|---|---|
| 改 AHK 代码 | 存盘重启即可 | 要重新编译 |
| 改 `ui\` 里的 HTML/JS/CSS | 重载配置或重启 | **一样**，不用重编译 |
| 需要 `runtime\AutoHotkey64.exe` | 要（它就是解释器） | 只有 `ahk` 类型要；webhook / download 已不需要 |
| 源码 / 密钥是否可见 | 是 | 否（能解包，但不再是明文文件） |

### 编译

```bat
node tools/build-exe.js
```

调 Ahk2Exe 把 `launcher.ahk` 编成 `dist\QuickLaunch.exe`（约 1.4 MB），再把运行时要的外部文件
一起放进 `dist\`，得到一个能直接双击的目录。Ahk2Exe 需要自己装：

- 从 <https://github.com/AutoHotkey/Ahk2Exe/releases> 下载解压，拿 `Ahk2Exe.exe`
- 放到 `tools\Ahk2Exe.exe`，或设环境变量 `AHK2EXE` 指向它

（`build-exe.js` 用的是项目自带的 `runtime\AutoHotkey64.exe` 当 base，版本自然对齐。）

### dist 里有什么

| 文件 | 必需 | 说明 |
|---|---|---|
| `QuickLaunch.exe` | ✅ | 编译产物 |
| `config.json` / `launcher.ini` | ✅ | 重编译**不会覆盖**已存在的，别怕丢配置 |
| `ui\` | ✅ | 界面（含 `ui\vendor\` 里的 YAML / TOML 解析器）；改界面不用重编译 |
| `lib\WebView2Loader.dll` | ✅ | WebView2 加载器 |
| `lib\libcurl-x64.dll` | 只有 `bindIp` / `resolve` 条目要 | 绑定源 IP / 域名解析指向（libcurl 通道）用。没有它时这些条目报错、其余条目照常；`lib\curl-licenses\` 一并带上 |
| `runtime\AutoHotkey64.exe` | 只有 `ahk` 类型要 | 跑别人的 `.ahk` 用。webhook / download 不依赖它，删掉也行 |
| `ql.cmd` / `run.bat` | 可选 | 自己会判断同目录有没有 exe |

`lib\WebView2\WebView2.ahk`、`ComVar.ahk`、`Promise.ahk` 已经被 `#Include` 编进 exe，**不用带**；
`pinyin.txt`（985 KB）运行时不读，也不用带。

### HTTP 子进程不再需要解释器

编译后 `A_AhkPath` 指向 **exe 自己**，不再是解释器。以前那行
`Run('"' A_AhkPath '" /ErrorStdOut "' SCRIPT_DIR '\webhook.ahk" "' spec '"')` 在编译版里
等于让 `QuickLaunch.exe` 去"跑一个脚本"—— 它不认这种参数（全进了自己的 `A_Args`），
目标脚本一次都不会执行，症状是 webhook / download 全部报「请求进程异常退出」。

现在改成**让进程自己当执行器**：`webhook.ahk` 已经并进主脚本，变成一个 `--webhook <spec>` 分支。

```ahk
; 编译版
Run('"' A_ScriptFullPath '" --webhook "' spec '"')
; 脚本版（得先有解释器才能跑 .ahk）
Run('"' A_AhkPath '" /ErrorStdOut "' A_ScriptFullPath '" --webhook "' spec '"')
```

那个分支在自动执行段的**最前面**就 `ExitApp`，不建窗口、不抢单实例锁、不读配置，
所以拿 exe 跑它是安全的。于是 `runtime\AutoHotkey64.exe` 只对 `ahk` 类型条目还有意义：
把它整个删掉，webhook / download 照样能跑（实测过：把 `dist\runtime\` 移走，
端到端 13 项全过）。省 1.25 MB，也多了一层"就算解释器被人换掉，联网路径也还是 exe 自己的代码"。

### 单实例跟着目录走

`INST_KEY = HashText(SCRIPT_DIR)`，所以 exe 和 .ahk 放**同一目录**会共用一把锁（只能跑一个）；
放**不同目录**则完全独立，各自的命令行也只连自己的实例。

### 三个必须知道的限制

1. **GUI 子系统**：和 `AutoHotkey64.exe` 一样。所以 `ql list` 在真 cmd 窗口里，提示符会抢在输出
   前面（输出不丢，只是位置难看），退出码也传不回来。这**不是编译引入的** —— 脚本版一模一样。
   要改只能编成 console 子系统，代价是双击弹黑窗。
2. **不是真机器码**：Ahk2Exe 做的是「解释器 + 压缩脚本」的打包，`Ahk2Exe.exe /restore` 能把源码
   提出来。对「别让人随手翻配置里的密钥」够用，对「防逆向」不够。
3. **杀软误报**：AHK 编译的 exe 有一定概率被误报，加白名单即可。

图标和版本信息可以用 Ahk2Exe 的 `/icon`、`/set-version` 补，`build-exe.js` 现在没传。

## 十、可以继续加的东西

- 签名密钥别写死在源码里：改成优先读环境变量 / DPAPI 加密文件，`SIG_KEYS` 只留兜底
  （现在 `/restore` 能把源码翻出来，见「九」的限制 2）
- `download`：进度条与中途取消、断点续传（`Range` + `.part` 续写）、`Content-Length`/哈希校验
- `download`：多文件批量下载（现在一个条目只下一个文件）
- webhook：请求历史、把常用请求存成条目
- webhook：自定义代理（`WINHTTP_OPTION_PROXY`）与「忽略证书错误」开关（内网自签证书场景）
- 定时调度：错过的补跑、失败重试/退避、cron 表达式、每月某日；
  再往下还可以做「上次执行状态」的界面展示（现在只有 `sched.log`）
- 窗口出现动画、亚克力背景（`DwmSetWindowAttribute` + `WS_EX_LAYERED`）
