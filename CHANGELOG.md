# Changelog

本文件记录 HanCode 的所有重要变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，并遵循
[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

### 新增

- **一般对话模式（chat mode）**：不指定运行目录即可直接使用（CLI 启动时直接回车、
  桌面端打开即用）。只读助手：读整机文件、联网检索、子 Agent、只读命令、持久记忆；
  不能创建/修改/删除文件。审计落在用户数据目录（`%APPDATA%\hancode\`，可用
  `HANCODE_DATA_DIR` 覆盖）。CLI 用 `/workspace <路径>`、桌面端用顶栏「绑定运行
  目录」按钮在中途选定目录：**同一会话**继续并升级为工作区模式。
- **会话归档 + 历史浏览器**：每次打开都是空会话（不再自动载入共享历史）。一次会话
  （打开/新对话/恢复 → 关闭/切换工作区/新对话）存为独立文件对
  `dataDir/sessions/<id>.jsonl` + `<id>.meta.json`，一般与工作区会话同库。桌面顶栏
  「历史会话」按钮列出历史（标题/模式/工作区/时间/条数），点「继续」恢复并写回原
  文件；CLI `/sessions`、`/resume <id>`。旧共享一般聊天首次运行导入为 legacy 会话。
- **全局规则文件 `rules.md`**：用户手动维护的 deny 清单（`[deny_read]` /
  `[deny_write]` / `[deny_command]`，支持路径前缀与 glob），HanCode 永远只读不写
  （代码层面硬性保护，规则文件与 `hancode.config.json` 任何工具都改不了）。首次
  运行播种带注释示例，规则在下一任务生效。读取（文件工具与只读命令）受限其中；
  写入额外限制在工作区内。
- **读取放宽到整机**：`read_file` / `list_files` / `search_text` 及只读命令白名单
  （`cat` / `ls` / `rg` / `tasklist` / `ps` 等）可读工作区外文件（受 `deny_read`
  约束）；白名单带防钻空子标记（`find -delete/-exec`、`sed -i`、`tar -x` 立即
  降级，`awk`/`python`/`node` 等解释器永不入白名单）。
- **回收站删除（`delete_file` 工具）**：删除统一移入系统回收站（Windows 回收站 /
  macOS 废纸篓 / Linux `gio trash`），系统机制不可用时移入自管隔离区
  `<数据目录>/trash/`（`.meta.json` 记录原路径可恢复）。原生删除命令
  （`rm`/`del`/`erase`/`rd`/`rmdir`）一律拒绝并引导使用 `delete_file`。
- **命令「爆炸半径」四档分类**：`read`/`test` 自动执行；`write`（工作区写/构建/
  全局包**安装**）super 模式自动批准；`system`（注册表、磁盘、服务、关机、全局
  配置、包**卸载**、`git reset --hard` 等整机/不可逆操作）与 `unknown`（无法归类）
  **任何模式都强制确认**——super 模式不再自动放行未知命令。
- **数据主目录 `getDataDir()`**：一般对话会话、审计回落、回收站隔离区、全局规则
  文件的统一落点；持久记忆不迁移（仍随配置目录，开发态 CLI 与安装版天然分离）。

### 变更

- **超级模式语义重定义：「不打扰，除非会伤机器」**。超级模式此前只自动放行
  `read`/`write` 档，`unknown`（认不出的命令）与 `system` 一样强制确认——导致
  `head && grep && bunx tsc && echo` 这类链因个别动词不在分类表里就频繁弹窗。
  现在超级模式自动放行一切确认项，**只有 `system` 档（磁盘/注册表/服务/关机/
  全局配置/包卸载/`git reset --hard` 等整机级或不可逆操作）与 `destructive` 档
  仍需确认**。硬拒绝层（原生删除、嵌套/内联执行、deny 规则、越出工作区的路径、
  下载执行）不受模式影响，照旧直接拒绝；因此自动放行的命令仍被路径边界约束在
  工作区内。桌面端超级模式警告文案同步更新。safe/normal 模式行为不变。
- **版本号自动化**：版本改为 `1.0.N`（N = 自 `v1.0.0` 标签以来的提交数）。新增
  pre-commit 钩子 `scripts/git-hooks/pre-commit`，每次提交自动更新 `package.json`
  末位版本并随提交入库；用 `git config core.hooksPath scripts/git-hooks` 启用。
  安装包文件名随版本号变化。
- **会话模型取代单文件历史**：废弃共享 `conversation.jsonl` 自动恢复与
  `appendSessionHistory`（绑定追加），改为按会话归档（见「会话归档 + 历史浏览器」）。
  绑定目录不再合并/覆盖任何旧文件，旧工作区记录各自作为独立历史会话保留。

- **内置技能 `paperbanana`（论文配图生成）**：输入论文方法章节文字与图注，多智能体
  流水线（规划→风格化→可视化→评审迭代）产出出版级学术示意图与统计图。与 vendored
  技能不同，本技能目录只含 HanCode 调用指令与**本地网关脚本**，
  **引擎从 PyPI 安装**（`paperbanana`，llmsresearch MIT 社区实现；学术原作为 dwzhu-pku
  的 ICML 2026 Spotlight 论文，Apache-2.0）。依赖检测通过既有 `pythonProbe` 机制探针
  引擎包并给出安装指引。API 接入走技能自带的 `ark_gateway.py`（纯标准库，
  127.0.0.1:8123）：把 `/chat/*` 与 `/images/*` 按路径分流到用户配置的两个 OpenAI
  兼容上游并各注各的 key，同时把 URL 形式的图像响应归一成 `b64_json`——「聊天与
  图像分属不同端点/不同 key」的平台（火山方舟双端点实测通过）也能一套配置跑通，
  key 收在网关侧不进命令行审计日志。产出配图在对话中内嵌展示。触发词聚焦
  「论文配图/学术配图」等差异化场景，与 ppt-master（整套 deck）分工互补。
- **内置三个第三方 PPT/设计技能（vendored, MIT）**：`skills/` 下新增
  `huashu-design`（HTML 原生高保真设计：设计感幻灯片/网页/App 原型/动画/信息图/
  小红书图文，先出三方向真稿供选，导出真文本框可编辑 PPTX）、`slide-maker`
  （学术/数据向 deck：原生图表+公式+演讲者备注+独立 critic 评审）、
  `office-academic-skill`（中文学术 Office 工作流：论文阅读报告/组会开题答辩
  PPT/Office 质检，纯标准库）。通用 PPT 触发词仍路由 ppt-master，三者触发词
  聚焦各自差异化场景。配套机制：`skill.json` 新增可选 `pythonProbe` 字段声明
  各技能的 Python 依赖探针（空数组 = 仅检查解释器；缺省回落旧 ppt-master
  探针），首次 `skill` 调用时的依赖检测按技能自身清单执行；上游来源与 commit
  记录在各 `skill.json` 的 `notes`，便于升级比对。
- **Desktop 对话内直接显示生成的图片**：任务生成/修改图片文件（PNG/JPG/JPEG/
  WebP/GIF/SVG/BMP）时，回复以 markdown 内嵌引用（`![描述](workspace相对路径)`）
  把图片直接渲染进对话气泡，不用再去文件管理器里找。实现分两层：
  - 模型层：Desktop 的 system prompt 新增 `ui.inlineImages` 规则，指示模型产出
    图片后以内嵌 markdown 引用收尾（相对路径、不贴 base64）；CLI 不传该选项，
    终端输出保持纯文本。
  - 渲染层：Electron 主进程注册 `hancode-img://` 自定义协议（standard+secure），
    `![描述](路径)` 中的本地路径被改写为协议 URL 按需读取。安全上只服务当前
    打开工作区内、白名单扩展名、单张 ≤ 20MB 的文件；realpath+包含校验拒绝路径
    穿越、symlink 逃逸、越界与非绝对路径；无法解析/文件缺失/格式不支持时显示
    占位文字而非碎图标；`javascript:` 等危险 URL 仍被 react-markdown 默认
    sanitizer 清除。历史对话恢复后旧消息的图片引用同样生效；远程（http/https）
    图片直接透传。新增 `test/prompt.test.ts`、`test/desktopImageSrc.test.ts`、
    `test/imageProtocol.test.ts` 覆盖上述分支。
- **视觉模型独立路由（`vision` 配置）**：主模型不支持图片输入时（如方舟 coding
  套餐的 `glm-latest`），可在 `hancode.config.json` 的 `vision` 段配置一套独立的
  视觉模型 API（`model` 必填，`baseURL`/`apiKey` 缺省回落主配置）——请求会话含
  image 内容块时自动走视觉模型，纯文本请求继续走主模型；`thinking` 语法按视觉
  模型所在端点自动判定；上下文压缩掉图片后自动回落主模型。
- **多模态（视觉）能力**：模型现在可以「看见」图片，覆盖四个场景：
  - `read_file` 读取 workspace 内的 PNG/JPEG/WebP/GIF 文件时以 Anthropic image
    内容块返回（不写 readState，不支持 offset/limit）。
  - `web_fetch` 抓到图片 URL（`image/*` content-type）时返回 image 内容块而非乱码
    文本，同样享受 TTL 缓存（上限 4MB）。
  - 新增 `screenshot` 工具：截取整个屏幕（含多显示器虚拟屏幕）作为 image 内容块，
    配合视觉模型即可「看屏幕干活」。隐私敏感：safe/normal 模式逐次确认，仅 super
    自动放行；截图临时文件读取后立即删除；首版仅支持 Windows（PowerShell 截屏）。
  - **Desktop 输入框支持图片**：粘贴（Ctrl+V）或拖入图片（PNG/JPEG/WebP/GIF，最多
    6 张、单张 ≤ 4MB）随消息发送，发送前的附件条可预览/移除；历史对话恢复时用户
    气泡同样显示缩略图。CLI 输入仍为纯文本，但可通过上述工具获得视觉能力。
- **Desktop 编辑配置文件快捷按钮**：顶栏新增 **编辑配置文件 / Edit config
  file** 图标按钮，点击用系统默认编辑器打开当前生效的 `hancode.config.json`
  （开发态为项目根的，打包态为 userData 的），方便快速修改表单未覆盖的
  字段（如 `web` 搜索适配器、`thinkingMode` 等）。
- **自动上下文压缩**：会话上下文超过阈值（默认 100 000 tokens，可经
  `compactionThresholdTokens` 配置，`0` 关闭）时，自动把较早的对话让模型
  摘要为一条「已压缩上下文」消息替换原历史。只在完整对话边界裁剪，
  tool_use/tool_result 配对保持合法；CLI 与 Desktop 均会显示压缩提示。
- **Desktop 历史折叠**：当前任务之前的消息自动折叠为「历史对话」横幅，
  点击展开；新任务开始时重新折叠。

### 优化

- **默认工具轮次上限 20 → 100**：`maxTurns` 限制的是单次任务内 LLM
  自主执行（工具循环）的轮数，每次用户提问都会重新计数；20 轮对超长任务
  （如 ppt-master 逐页生成）太容易触顶截断，默认改为 100。可在
  `hancode.config.json` 的 `maxTurns` 自行覆盖。
- **Desktop 渲染性能**：消息气泡与 Markdown 渲染改为 memo 按需重渲染，
  流式输出按 ~80ms 增量缓冲合并，流式期间跳过代码高亮、自动滚动改为
  立即定位——长会话不再因每个 token 触发全量重渲染而卡顿。

### 修复

- **`echo` 与包运行器（`bunx`/`npx` 等）不再误判为 unknown 档**：命令按动词
  逐段分类，但 `echo`/`printf` 不在只读白名单、`bunx`/`npx` 不在任何分类表，
  导致 `head && grep && bunx tsc && echo OK` 这类高频链整条落入 unknown 档
  强制确认。现在：`echo`/`printf` 归入 `read` 档（只写 stdout，重定向另由
  重定向规则拦截）；`bunx`/`npx`/`pnpx`/`bun x`/`npm exec`/`pnpm dlx`/
  `yarn dlx` 识别为包运行器，按被包装的动词重新分类且**不低于 `write` 档**
  （运行器可能从 registry 拉包执行，与 `npm install` 的 write 档一致；被包装
  动词为 `system` 档则透传 `system`；带 `-p <pkg>` 等无法可靠定位被包装动词的
  flag 时维持 `unknown` 不放水）。normal 模式下这类链从"每次必弹窗"变为
  write 档一次确认，审计理由也更准确。
- **第三方 Anthropic 兼容网关 400 InvalidParameter**：主循环此前固定发送
  `thinking: {type: "adaptive"}`（官方 4.6+ 模型语法），火山方舟等兼容网关
  不认识该写法，每个请求都被 `400 InvalidParameter` 拒绝。新增
  `thinkingMode` 配置（`auto` / `adaptive` / `budget`，默认 `auto`）：
  `auto` 按 `baseURL` 判定——官方 API 发 `adaptive`，其他网关改发老语法
  `{type: "enabled", budget_tokens}`（`budget_tokens` 由 `effort` 映射，
  4096–48000）；Desktop 设置面板同步新增「思考模式」下拉。
- **模型流式输出非法 JSON 不再导致整个任务失败**：当模型生成的工具调用参数
  不是合法 JSON（如非法转义 `\-`、非法数字）时，SDK 的惰性解析会在读取
  `tool_use.input` 时抛出 `JSON Parse error`，此前会直接终止整个任务。
  现在改为对该工具调用返回可恢复的 `is_error` 结果并中和坏块，模型可在
  下一轮重新生成调用；会话历史保持可序列化、tool_use/tool_result 配对完整。
- **max_tokens 截断的工具调用不再执行**：模型输出撞到 `max_tokens`（64 000）
  上限时，消息里的 `tool_use` 参数 JSON 多半被拦腰截断——轻则抛
  `JSON Parse error: Unterminated string`，重则解析"成功"但悄悄缺字段。
  现在检测 `stop_reason === "max_tokens"` 时不执行该消息中的任何工具调用，
  返回可恢复的 `is_error` 结果并提示模型拆小步骤（如多次 `write_file`/
  `edit`、更短内容）后重试；截断块同样被中和，历史保持可序列化。

### 新增

- **历史对话持久化**：CLI 与 Desktop 模式按工作区把对话记录保存到
  `<工作区>/.hancode/conversation.jsonl`（JSONL，每行一条 API 格式消息），
  重启后自动恢复最近 200 条作为上下文，并在界面/终端中重新显示；
  恢复时会截掉末尾未配对 `tool_use` 等不完整片段，保证上下文始终是合法 API 历史。
  CLI 输入 `new`、Desktop 点 **新对话 / New Chat** 按钮即可清空重新开始。

## [1.0.0] - 2026-07-15

首个稳定版本。在 MVP 基础上补齐 Bash 工具、联网能力、桌面端与权限模式，并完善测试与文档。

### 新增

- **`bash` 工具**：运行 Bash 命令字符串，通过固定 Bash 以 `--noprofile --norc -lc` 执行；
  解析并分类命令——只读/测试命令自动放行，修改 workspace、删除、安装依赖、未知或复杂命令交互确认；
  拒绝 download-and-execute、嵌套 shell wrapper、全局安装、workspace 外/系统路径、命令替换等绕过模式。
- **Web 工具**：
  - `web_search` 支持 `searxng`、`tavily`、`brave` 三种适配器；searxng 无需商业 Key，
    仅需配置 `searxngEndpointUrl`（也可用 `SEARXNG_ENDPOINT_URL` 环境变量）。
  - `web_fetch` 默认直接 HTTP 抓取，也可配置为 `tavily` 提取模式。
  - SSRF 防护：拒绝 URL 凭据、localhost、私有网段、link-local/multicast 地址及 blocklist 域名；
    `http://` 自动升级为 `https://`；不静默跟随跨主机重定向。
- **Desktop 应用**：基于 Electron + React 的 GUI，Agent 核心运行在 Bun Sidecar 子进程中，
  通过 JSONL 协议与主进程通信；支持 `desktop:dev` 开发与 `desktop:build` 构建。
- **权限模式**：`safe`（全部确认）、`normal`（安全自动、危险确认，默认）、
  `super`（自动批准大部分命令，但 `rm`、`git reset --hard` 等 destructive 命令永远需确认）。
- **用量统计**：记录并展示 token 用量。
- **综合测试**：覆盖 agent loop、权限模式、命令策略、web 工具等，用例扩充至 124 个。
- **文档**：README 补充使用场景、架构说明与权限模式介绍。
- **配置增强**：`hancode.config.json` 新增 `web` 配置段（搜索/抓取适配器、域名 allow/block）。

### 变更

- Desktop 端 electron 导入由默认导入 + 解构改为 ES 命名导入。

### 已知限制

- 目前无真正的 OS/container sandbox，允许的命令仍可能修改 workspace 内文件；
  后续可接入 Docker、WSL 或其他 sandbox runner。
- Web 工具不支持认证、Cookie、自定义请求头、POST、表单提交或 JavaScript 渲染。

## [0.1.0] - 2026-06-22

初始 MVP 版本。基于 Bun + TypeScript + Anthropic Claude API tool use 的 Coding Agent，
提供终端 CLI 与 6 个内置工具。

### 新增

- **Agent 核心**：基于 Claude tool use 的对话循环（`agent/loop.ts`）、系统提示词构造、
  事件渲染与类型定义。
- **6 个内置工具**：`read_file`、`list_files`（glob 风格）、`search_text`（正则）、
  `edit_file`（精确替换）、`write_file`、`run_command`（argv 风格，策略受限）。
- **安全层**：
  - workspace 路径固定 + canonicalize，拒绝路径穿越、UNC/network path、workspace 外路径。
  - `run_command` 仅接受 `command + args`，以 `shell: false` 的 argv 方式执行，不接受 shell 字符串。
  - 命令写入 `.hancode/commands.jsonl` 审计日志。
  - stdout/stderr 长度受限；对未知或会修改 workspace 的命令交互确认，非 TTY 下默认拒绝。
- **CLI**：`bun run chat` 持续对话、`bun run once` 一次性任务；启动时输入 workspace 路径。
- **配置系统**：`hancode.config.json` 管理 API Key、模型、Base URL、`maxTurns`、`effort`。
- **初始测试**：覆盖 commandPolicy、editFile、outputLimit、paths。

[1.0.0]: https://github.com/zrx-1234/HanCode/compare/v0.1.0...v1.0.0
[0.1.0]: https://github.com/zrx-1234/HanCode/releases/tag/v0.1.0
