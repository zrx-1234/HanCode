# PaperBanana：论文配图生成

生成**出版级学术配图**：输入论文方法章节文字与图注，多智能体流水线（输入优化→规划→风格化→可视化→评审迭代）产出高分辨率示意图；有数据时也可生成统计图。适合给论文补单张配图，**不是**做整套演示文稿（那用 ppt-master / slide-maker）。

## 引擎检查（首次使用）

引擎是 PyPI 包 `paperbanana`（社区实现，MIT），**不在本技能目录里**。每次任务开始先检查：

```bash
paperbanana --version
```

不可用则安装（Windows 下 `python3` 改 `python`；安装命令需用户确认）：

```bash
python -m pip install -r ${SKILL_DIR}/requirements.txt
```

可选体检：`paperbanana doctor`（检查依赖、API key、参考数据）。

## API 配置（本地网关模式）

本工作流通过**技能自带的本地网关**（`${SKILL_DIR}/ark_gateway.py`）接入用户的 OpenAI 兼容端点。网关解决两个现实问题：

1. **分端点/分 key**：方舟等平台的聊天与图像生成分属两个端点、各有独立 key（如 coding 端点无图像路由、v3 端点无聊天路由）。paperbanana 只支持单一 `OPENAI_BASE_URL`，直接对接必有一半 404。网关在本地按路径分流（`/chat/*` 与 `/images/*` 各走各的上游与 key），paperbanana 只看见一个端点。
2. **图像格式归一**：部分上游返回 URL 形式的图像条目，而 paperbanana 只解析 `b64_json`——网关自动把 URL 拉回并转成 base64 内联（同时向上游注入 `response_format: b64_json`）。

配置分两层，**key 全部收在网关侧**，paperbanana 的 `.env` 只指向本地网关（key 不进命令行、不进 HanCode 审计日志）：

**第一层：`.hancode/paperbanana/gateway.json`**（首次使用时向用户询问四项填入）：

```json
{
  "chat_base_url":  "https://ark.cn-beijing.volces.com/api/coding/v3",
  "chat_api_key":   "<聊天/VLM 端点的 key>",
  "image_base_url": "https://ark.cn-beijing.volces.com/api/v3",
  "image_api_key":  "<图像生成端点的 key>"
}
```

**第二层：`.hancode/paperbanana/.env`**（固定模板，与网关配套写死）：

```
OPENAI_API_KEY=local-gateway-no-key-needed
OPENAI_BASE_URL=http://127.0.0.1:8123
VLM_PROVIDER=openai
VLM_MODEL=<文本+视觉理解模型，负责规划与评审>
IMAGE_PROVIDER=openai_imagen
IMAGE_MODEL=<图像生成模型，负责出图>
```

要点：

- **image provider 必须写 `openai_imagen`**（注册名，不是 `openai`——那是 VLM 的注册名；写错会直接报 Unknown image provider）。
- 模型/provider 走**无前缀别名** `VLM_PROVIDER`/`VLM_MODEL`/`IMAGE_PROVIDER`/`IMAGE_MODEL`（引擎实际读取这组环境变量名）。
- `.env` 从**运行目录**读取，所以生成命令必须 `cd` 进 `.hancode/paperbanana/` 再执行（见下文模板）。
- **图像模型必须支持文生图**。若流水线在 Visualizer/图像阶段报错，最常见原因是所选 image 模型只有视觉理解没有生成能力——引导用户换图像生成模型，而不是反复重试。
- 配置一次后跨任务复用；用户换端点/模型时改 `gateway.json`（连接层）或 `.env`（模型层），并分别用 `curl http://127.0.0.1:8123/healthz` 与 `paperbanana show-config` 核对（不要把 key 全值贴给用户看）。

## 网关启动（每次生成前）

网关是纯标准库 Python 脚本，监听 `127.0.0.1:8123`。生成前先探活，死了拉起：

```bash
curl -s http://127.0.0.1:8123/healthz
```

无响应则后台启动（Windows 下用 `python`）：

```bash
python ${SKILL_DIR}/ark_gateway.py --port 8123 --config .hancode/paperbanana/gateway.json &
```

等 1-2 秒后重探 `healthz`，返回 `{"ok": true, ...}` 即就绪。网关进程会随会话常驻；端口被占说明已有实例活着，直接复用即可。注意 `--config` 用工作区相对路径，配合生成时的 `cd .hancode/paperbanana` 语境时写成绝对路径或先 `cd` 再启动均可。

## 生成流程

0. **前置检查**：引擎 `paperbanana --version`（见上）、网关 `healthz` 探活（见「网关启动」）——两项都绿才继续。
1. **准备输入**：把用户给的方法文字/论文段落写入 `.hancode/paperbanana/input.md`（不要把长文本直接塞进命令行参数）。
2. **生成**（固定模板；`cd` 使 `.env` 与 `outputs/` 各归其位；模型/provider 已在 `.env` 声明，命令行无需重复）：

```bash
cd .hancode/paperbanana && paperbanana generate \
  --input input.md \
  --caption "<图注：这张图要传达什么>" \
  --optimize --auto --verbose
```

常用旗标：`-ar 16:9` 宽高比（可选 1:1/3:2/3:4/4:3/9:16/16:9/21:9）；`-f png|jpeg|webp` 输出格式；`--image <参考图路径>` 可附手绘草图/白板照片引导出图（可重复）；`-n <轮数>` 固定迭代轮数（默认 3）。

3. **产出**：`.hancode/paperbanana/outputs/run_<时间戳>/final_output.png`，同目录含各轮中间迭代与元数据。
4. **展示与交付**：
   - 把最终图复制到用户指定的交付位置（未指定时先问，默认建议 `figures/` 等论文资产目录）。
   - 回复中用 `![图注](workspace相对路径)` **内嵌展示**最终图（对话界面直接渲染，配合本产品的内嵌图片功能）。中间迭代图按需列出路径即可。
5. **迭代修改**：用户不满意时续跑最近一次（`cd` 同目录）：

```bash
cd .hancode/paperbanana && paperbanana generate \
  --continue --feedback "<修改意见>"
```

需要回到更早的某次 run：`--continue-run <run id>`（id 即 `outputs/run_` 目录名去掉前缀）。

6. **统计图**（用户给数据时）：

```bash
cd .hancode/paperbanana && paperbanana plot \
  --data <csv/json 路径> \
  --intent "<这张图要传达的数据洞察>" \
  --output <输出路径>
```

## 约束与提醒

- 长流程：`--auto` 迭代有安全上限（默认 30 轮）；建议运行时 `maxTurns ≥ 60`。
- API 费用与耗时由端点决定；一次生成含多轮 VLM + 图像调用，向用户如实报告耗时。
- 引擎问题排查顺序：`paperbanana --version` → 网关 `healthz` → `.hancode/paperbanana/gateway.json` 与 `.env` 各项是否齐全（尤其 `IMAGE_PROVIDER=openai_imagen`）→ `paperbanana show-config`（打印实际生效配置，注意别把 key 贴给用户看全值）→ `paperbanana doctor`。报 `Unknown image provider: openai` 即 `.env` 写错了 provider 名；上游 404/401 类错误先查 `gateway.json` 的两个 base URL 与 key 是否对号。
- 若用户端点是单一多模态模型且同 key 同路由（无分端点问题），可以不走网关：`.env` 的 `OPENAI_BASE_URL`/`OPENAI_API_KEY` 直接填真实端点与 key 即可（网关只是兼容分端点的手段，不是必经）。
