# Why 层：CLI 与只读 MCP

Why 层把本机 Claude Code、Codex、Cursor、DeepSeek Harness、Pi 与 Weft 画布里的对话放进同一份索引。从一个文件、一句原话、一个网址或 arXiv 论文编号出发，结果会指回命中的原始轮次。

## 安装

安装命令并建立本地索引：

```bash
npm install -g weft-canvas
weft index
```

### 接入只读 MCP 服务

在准备使用它的项目目录中运行：

```bash
weft setup mcp
```

它会为 Claude Code 写入当前项目的 `.mcp.json`，并在 `~/.codex/config.toml` 中注册 Codex MCP。查询仍以当前工作区为范围。MCP 服务只能检索与回忆，不能编辑画布或来源会话。

其他支持本地 stdio 服务的客户端，可使用 `weft mcp` 启动。运行服务的机器需要 Node.js 20 或更新版本，以及受支持的本地会话日志。也可参照[手动配置示例](https://github.com/zyaochen/weft/tree/main/cli#mcp-clients-and-directories)。

服务会在 `~/.weft` 中写入派生索引，并把检索到的历史返回给调用它的 Agent；该 Agent 可能将内容发送给其配置的模型服务。原始会话日志不会被修改。

### 可选的 Codex Skill

```bash
mkdir -p .agents/skills && cp -R /path/to/weft/protocol/adapters/codex/skills/weft .agents/skills/
```

此命令把仓库中的 Codex Skill 复制到当前项目。它可以运行 CLI 查询，或在 Weft 桌面应用中打开受支持的会话（本地桥接作为后备路径）。Skill 安装与 MCP 注册是两个入口，不会增加编辑画布的 MCP 工具。

### 可选：加入项目规则

```bash
weft setup rules
weft setup rules --remove
```

第一条命令会在当前项目的 `CLAUDE.md` 与 `AGENTS.md` 中加入带标记的规则，要求 Agent 在改动文件前先检查相关历史。第二条命令只移除这段标记内容，不会写入全局指令文件。

## CLI 命令字典

Harness 内的原生查询入口及其发布状态，参见 [DeepSeek Harness 插件](./deepseek-harness#查询历史)。原生工具的 `why_find`、`why_recall` 分别对应这里 MCP 的 `find`、`recall_turn`。

| 命令 | 作用 |
|---|---|
| `weft index [--full] [--canvas <dir>]` | 建立或刷新索引；可同时记住画布备份目录 |
| `weft why <path> [--include-read] [--all] [--limit N] [--json]` | 显示碰过某个文件、网址或论文的轮次 |
| `weft why <path>:<line>[-<line>] [--all] [--limit N] [--json]` | 指出文件这几行现在的文字是哪几轮有记录的对话写进去的（与磁盘上的文件做文本比对） |
| `weft why --check <path> [--fresh] [--json]` | 低成本检查这个对象是否存在历史 |
| `weft find "<phrase>" [--in q\|a\|m] [--limit N] [--json]` | 在问题、回答或材料中做不区分大小写的精确检索。多个词的短语没有任何一轮原样说过时，另列出同一条问题、回答或材料里出现了全部词的轮次，词离得越近越靠前 |
| `weft recall <session> <n>` | 完整输出某一轮对话 |
| `weft status` | 查看索引规模与证据覆盖率 |
| `weft purge [--cache]` | 删除全部派生数据，或只删除可重建缓存 |
| `weft events <session-file> [--touches]` | 把一个来源文件投影为标准事件 |
| `weft mcp` | 通过 stdio MCP 提供四个只读工具 |
| `weft setup [mcp \| rules [--remove]]` | 查看或修改项目接入状态 |

`<path>` 可以是绝对路径、相对当前工作区的路径、网址，或 `arxiv:<id>`。

## MCP 工具字典

| 工具 | 参数 | 返回内容 |
|---|---|---|
| `why_check` | `path` | 一行说明该对象有无历史 |
| `why_file` | `path`，可选 `lines`（`"42"` 或 `"40-60"`）、`include_read`、`limit` | 命中的轮次与观察到的文件改动；带 `lines` 时，返回写下这几行现有文字的轮次 |
| `find` | `phrase`，可选 `in`、`limit` | 问题（`q`）、回答（`a`）、材料（`m`）或全部范围内的精确命中；没有精确命中时，另列出全部词都出现的轮次并注明 |
| `recall_turn` | `session`、`turn` | 一轮完整的问题、回答与工具轨迹 |

## 输出标记字典

| 标记 | 含义 |
|---|---|
| `Q` | 用户问题的原文片段 |
| `A` | Agent 回答的原文片段 |
| `M` | Weft 画布节点所附的文字材料 |
| `Δ` | 从工具调用中观察到的编辑或写入 |
| `≈` | 从回答中提取的候选解释，不是已经核验的事实 |
| `↗` | 回到来源轮次或画布节点的入口 |
| `←` | 按行查询时：有一次记录在案的写入或编辑把这一行的文字放进了文件 |

Cursor 的 agent 记录只有工具调用、没有调用结果，也没有逐条消息的时间。`Δ` 取自调用本身（补丁、被替换的字符串、写入的文件），所以失败的编辑和成功的编辑列出来一样；显示的时间是客户端盖在问题上的分钟级时间戳；删除文件不会列出。工作目录取自项目文件夹里的 `.workspace-trusted`；没有这个文件时，用文件夹名去对本机现存的目录，只有恰好一个对得上才采用（Windows 上不做这一步），再不行就用记录里碰过的路径。三者都没有的记录按无工作目录入索引。

## 例子

### 找到修改过一个文件的对话

```text
$ weft why src/lib/api.ts
why src/lib/api.ts · 12 个相关轮次，来自 6 个会话
claude-code  ✏️ 修改  Q: 能否判断模型是否支持多模态？
             Δ storedProviders → storedProviders, storedVision…
```

需要同时查看只读操作时加 `--include-read`；需要取消默认结果上限时加 `--all`。

### 找到写下某一行的那一轮

```bash
weft why src/lib/api.ts:42
weft why src/lib/api.ts:40-60
```

读的是磁盘上此刻的文件。对范围内的每一行，Weft 重新读一遍改过这个文件的会话记录，指出哪一轮的写入或编辑带着这段一模一样的文字（不计缩进）。多轮写过同样的文字时，报最近的一轮，并注明更早还有几轮。行表下面是和 `weft why <path>` 相同的轮次块，每块标出它写了哪几行（`←`）。

这是文本比对，不是 blame：

- 它不证明这一行从那一轮之后没有再变过。
- 字母和数字加起来不足三个的行（空行、`}`）以及单独一个关键字的行太常见，不归到任何一轮。
- 没有记录在案的写入者，说明这一行是手敲的、由命令或格式化工具产生的，或者写它的会话不在这台机器上。
- 范围最多取 400 行；只读最近改过该文件的 60 个会话；超过 32,000 字符的调用只读到这个位置。遇到其中任何一种情况，回答里都会写明，并列出有几轮改动因为会话文件读不回来而没有参与比对。

### 找到一个概念出现在哪里

```text
$ weft find "context.committed" --in q
find "context.committed" · 21 个相关轮次，来自 12 个会话
claude-code  Q: ……把 context.committed 加入事件契约……
codex        Q: ……context.committed 已经实现了一半……
```

用 `--in a` 只搜回答，用 `--in m` 只搜画布材料。

### 找到一篇论文或一个网页

```bash
weft why arxiv:2606.26733
weft why https://example.org/paper
weft find "arxiv" --in m
```

### 完整查看某个命中轮次

复制 `why` 或 `find` 输出中的会话 id 与轮次编号：

```bash
weft recall <session-id> <turn-number>
```

如果已安装桌面版，`↗` 链接会打开对应的轮次或画布节点。

需要可视化浏览会话、编辑上下文图时，继续阅读 [Agent 对话地图](./session-atlas)。
