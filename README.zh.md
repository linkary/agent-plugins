# agent-plugins (ap)

一个用于 **LLM Agent Skills**、**Subagent**、**Commands**、**Rules** 与 **MCP 服务配置** 的集中管理与跨工具同步 CLI。

<div align="center">
  <a href="assets/intro.mp4">
    <img src="assets/intro.gif" alt="agent-plugins demo" width="800" />
  </a>
  <br />
  <sub>点击查看完整视频</sub>
</div>

视频源码与生成流程：[Remotion 脚手架](./video/README.md) · [项目专属 skill](./.agents/skills/agent-plugins-video/SKILL.md)。执行 `bun run video:build`，用真实 CLI 演示重新生成 MP4 和 GIF。

## 核心约定

- Central skills 目录（默认）：`$HOME/.agent-plugins/skills/<skill-name>/`
- Central agents 目录（默认）：`$HOME/.agent-plugins/agents/<agent-name>/`
- Central commands 目录（默认）：`$HOME/.agent-plugins/commands/<command-name>/`
- `add/rm/update` 默认管理的是 central 中的条目
- `sync`：central -> 目标工具（单向复制，支持冲突处理）
- `collect`：目标工具 -> central（用于把分散在各处的条目收集回来，支持冲突处理）
- `skills migrate`：原生/旧目录中的技能包 -> 与 sync/collect 相同策略选出的目的地，支持预览并保留可恢复的原件。
- Commands 支持两种形式：**file-form**（单个 `.md` 文件）和 **directory-form**（包含多个文件的目录）
- Rules 的 `sync/collect` 支持增量全局文本条目和原生模块化规则文件，并隔离 local/global scope；触发方式与格式限制详见 [Rules 兼容性](#rules-兼容性)。
- MCP 的 `sync/collect` 也使用 target-aware 转换；不支持的传输/字段会在写入前标记为 `incompatible` 或 `lossy`

可通过环境变量覆盖默认目录：

- `APG_HOME` 或 `AGENT_PLUGINS_HOME`：覆盖 `~/.agent-plugins`
- `CODEX_HOME`：覆盖 Codex 原生配置、agent 目录与旧 skills 导入目录；当前用户 skills 仍使用 `~/.agents/skills`。

## 安装与构建

本项目使用 Bun 开发/构建，但产物可在 Node.js（>= 20）下运行：

```bash
bun run build
node dist/cli.mjs --help
```

发布到 npm 后会提供两个命令入口：

- `ap`（简写）
- `agent-plugins`（全称）

## 交互体验

交互功能（选择、冲突处理、浏览）使用基于 ink 的 TUI：

- **SkillBrowser / CommandBrowser**：左右双面板视图，左侧为可导航列表，右侧为元信息面板。支持搜索（`/`）、vim 风格导航（`j/k/f/b/d/u/g/G`）以及回车打开。
- **FileBrowser**：目录级导航，用于 directory-form 条目。
- **FileViewer**：支持语法高亮和滚动的文件查看器。

## 命令概览

`skills`、`agents`、`commands`、`rules` 与 `mcp` 共用生命周期子命令。`organize` 是兼容性感知的整理流程：先扫描 target，再预览精确重复项，只对安全场景给出变更。

### Skills

```bash
# 列出 central skills
ap skills list

# 查找 skills（本地 + 在线）
ap skills find [query]
ap skills find react --limit 10
ap skills find react --offline

# 浏览与查看 skills（交互式 TUI）
ap skills show

# 添加 skill（git 或本地路径）
ap skills add <git-url|local-path> [--name <skill>] [--ref <ref>] [--force]

# 更新 skill（根据 add 时记录的来源）
ap skills update [<skill>...] [--all] [--dry-run] [--force]

# 同步 central -> 目标工具
ap skills sync [<skill>...] --target <target> [--scope local|global] [--shared|--native] [--dry-run] [--force]

# 从目标工具收集 -> central
ap skills collect [<skill>...] --target <target> [--scope local|global] [--shared|--native|--legacy] [--all] [--dry-run] [--force]

# 按统一目的地策略迁移现有技能包，默认保留来源入口的符号链接
ap skills migrate --from codex,cursor,opencode --scope local --dry-run
ap skills migrate [<skill>...] --from <targets> --scope local|global [--shared|--native] [--surface app|ide|cli] [--all] [--mode link|copy|move]

# 删除 skill（无参数时进入交互模式）
ap skills rm [<skill>...] [--target <...>] [--scope local|global] [--shared|--native] [--dry-run]

# 整理所选 target 中内容完全相同的 skills
ap skills organize [<skill>...] --target <target> [--scope local|global] [--shared|--native] [--dry-run] [--force]
```

### Commands

```bash
# 列出 central commands
ap commands list

# 查找 commands（本地 + 在线）
ap commands find [query]

# 浏览与查看 commands（交互式 TUI）
ap commands show

# 添加 command（git 或本地路径）
ap commands add <git-url|local-path> [--name <cmd>] [--ref <ref>] [--force]

# 更新 command
ap commands update [<command>...] [--all] [--dry-run] [--force]

# 同步 central -> 目标工具
ap commands sync [<command>...] --target <target> [--scope local|global] [--dry-run] [--force]

# 从目标工具收集 -> central
ap commands collect [<command>...] --target <target> [--scope local|global] [--all] [--dry-run] [--force]

# 将 central commands 转成 central skills；target 选择调用元数据
ap commands migrate [<command>...] --target antigravity|cursor|codex|claude-code [--all] [--dry-run] [--force]

# 删除 command
ap commands rm [<command>...] [--target <...>] [--scope local|global] [--dry-run]

# 整理所选 target 中内容完全相同的 commands
ap commands organize [<command>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### Agents

```bash
# 列出 central agents
ap agents list

# 查找 agents（本地 + 在线）
ap agents find [query]

# 添加 agent（git 或本地路径）
ap agents add <git-url|local-path> [--name <agent>] [--ref <ref>] [--force]

# 更新 agent
ap agents update [<agent>...] [--all] [--dry-run] [--force]

# 同步 central -> 目标工具
ap agents sync [<agent>...] --target <target> [--scope local|global] [--dry-run] [--force]

# 从目标工具收集 -> central
ap agents collect [<agent>...] --target <target> [--scope local|global] [--all] [--dry-run] [--force]

# 删除 agent
ap agents rm [<agent>...] [--target <...>] [--scope local|global] [--dry-run]

# 整理所选 target 中内容完全相同的 agents
ap agents organize [<agent>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### Rules

```bash
# 列出 central rules
ap rules list

# 查找 rules（本地 + 在线）
ap rules find [query]

# 浏览与查看 rules（交互式 TUI）
ap rules show [rule]
ap rules show --target cursor --scope local

# 添加 rule（git / 本地路径 / 单文件）
ap rules add <git-url|local-path|rule-file> [--name <rule>] [--ref <ref>] [--force]

# 同步 central -> 目标工具
ap rules sync [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]

# 从目标工具收集 -> central
ap rules collect [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]

# 删除 rule
ap rules rm [<rule>...] [--target <...>] [--scope local|global] [--dry-run]

# 校验规则（空文件/同名冲突）
ap rules validate

# 整理所选 target 中 canonical 内容完全相同的 prompt-rules
ap rules organize [<rule>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

### MCP

```bash
# 列出 central MCP 服务器
ap mcp list

# 查找 MCP 服务器（本地 + 在线）
ap mcp find [query]

# 查看 MCP 服务器详情
ap mcp show [server]

# 同步到原生配置，或显式导入旧 adapter 文件
ap mcp sync [<server>...] --target <target> [--scope local|global] [--dry-run] [--force]
ap mcp collect [<server>...] --target <target> [--scope local|global] [--legacy] [--dry-run] [--force]

# 整理所选 target 中内容完全相同的 MCP 服务器
ap mcp organize [<server>...] --target <target> [--scope local|global] [--dry-run] [--force]
```

说明：Cursor 的全局 rules 操作使用 **User Rules（Settings 文本）**。`sync/collect` 按内容条目增量合并，删除使用单独的移除操作。
设置了 `AP_CURSOR_USER_RULES_FILE` 时优先使用该文件，否则尝试 Knowledge Base API；旧版本回退到 `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`（`ItemTable[aicontext.personalContext]`）。

### 别名

根命令组支持简写：

| 全称       | 别名                  |
| ---------- | --------------------- |
| `skills`   | `skill`, `sk`, `s`    |
| `agents`   | `ag`                  |
| `commands` | `command`, `cmd`, `c` |
| `rules`    | `rule`, `rl`, `r`     |

子命令也支持简写（按位置解析）：

```bash
ap s ls           # skills list
ap s a /path      # skills add
ap s o            # skills organize
ap c ls           # commands list
ap c show         # commands show
```

### 兼容性感知的 Organize

- `organize` 只按精确 canonical 内容比较；同名不代表可合并。
- Skills 的共享目标是 `.agents/skills`。相同物理路径会去重，保留的目的地不会被 target 别名删除；organize 映射仍只包含 `agents`，其他原生副本为 report-only。
- commands、agents、rules、MCP 的官方存储模型目前仍以各工具自有格式为主，所以大多数跨工具场景仍以预览 / report-only 为主。
- `organize` 不会改写 `config.json`；如果 include 配置还保留旧 target，后续 `sync` 仍可能把被移除的副本重新生成出来。

### 目标

`--target` 支持 `all`、逗号分隔（如 `--target cursor,codex`）或重复传入（如 `--target cursor --target codex`）。

支持的目标：`cursor`、`codex`、`claude-code`、`antigravity`、`agents`、`opencode`、`qoder`、`qodercli`。

## 同步目标与默认路径（macOS）

通用 scope 优先级是：显式 `--scope` > target 配置中的 `defaultScope` > `global`。`--scope local` 的 `<project>` 使用最近的 Git root，找不到时使用起始目录。Qoder/QoderCLI 的 rules 操作统一默认 local，不支持的 global 操作明确报错；非法 scope 在访问配置前报错。详见 [操作矩阵](./docs/reference/rules.md#current-repo-operation-coverage)。

没有配置 local 默认值时，`ap s sy -t agents` 会把 skills 同步到 `~/.agents/skills`。可以显式指定 scope：

```bash
ap s sy -t agents --scope global  # ~/.agents/skills
ap s sy -t agents --scope local   # <project>/.agents/skills
```

`agents` 是一个**只同步 skills 的目标**，不负责同步 agents、commands、rules、MCP、hooks、settings 或 plugins。

许多工具会发现共享 skills，但 `~/.agents` 不是所有工具通用的配置根目录。部分工具还支持共享 agent 定义、指令文件或插件市场入口，各自的路径和格式仍有区别。项目级 `.agents` 支持也不能推导为用户级 `~/.agents` 支持。

Qwen Code 和 Pi 的官方文档明确支持项目与用户两级共享 skills。2026-11-06 的独立实测确认 Qoder CLI `1.1.81` 在用户与项目两级均发现原生和共享 skills，项目正文展开已验证；用户正文测试受已有扩展阻挡。Qoder IDE 仍保留此前的用户报告，不能套用 CLI 结论。详见 [实证记录](./docs/reference/skills.md#qoder-shared-skill-observations)和[四客户端实测](./docs/reference/validation.md)。

[Skills 目录策略](./docs/reference/skills.md#default-destination-recommendation) 已统一为共享优先：确认支持的 Codex、OpenCode、本地 Cursor 两级 scope，以及 Antigravity 项目默认使用共享目录。Claude、Qoder 的两级 scope，以及 Antigravity 的用户 scope，目前仍默认使用当前原生目录。Qoder CLI 的代码策略尚未吸收新实证，仍拒绝 `--target qodercli --shared`；可通过现有 `agents` writer 配合明确 scope 写入已实测的共享布局。Qoder IDE 尚未独立复现；Claude 与 agy 用户共享候选在受测版本中未观察到。`--native` 选择当前原生目录；`--shared`（别名 `--share`）选择共享目录并先校验客户端能力。sync、collect、show、rm、organize 和 migrate 复用同一策略。`$APG_HOME` 与通用 scope 默认值不变，Qwen/Pi 可使用已有 `agents` writer。

默认值切换不会自动移动或删除旧文件。`collect --native` 读取当前原生副本，`collect --legacy` 仅读取明确声明的旧目录；`--legacy` 仅限 collect。Codex 当前原生目录本来就是 `.agents/skills`，`.codex/skills` 仍是旧目录导入来源。Antigravity 用户 `--surface app` / `--surface ide` 选择 `~/.gemini/config/skills`，`--surface cli` 选择 `~/.gemini/antigravity-cli/skills`；该参数也适用于 migrate。Cursor Cloud 个人技能上传需执行 `ap s sy -t cursor --scope global --native` 写入 `~/.cursor/skills`。客户端待验证项见 [调研清单](./docs/reference/research.md)。

可先执行 `ap skills migrate --from codex,cursor,opencode --scope local --dry-run`，再指定名称或 `--all` 应用。来源为所选客户端的当前原生与旧目录，排除目的地及其物理别名。默认 link 模式保留可恢复原件，将来源入口改为符号链接；copy/move 模式需显式选择。迁移与 sync/collect 使用相同默认值和位置参数，不导入 central 内容。无效位置选择、同名来源内容冲突都会在写入前停止。共享发现能力不会扩大 organize 的删除兼容范围。详见 [迁移步骤与限制](./docs/reference/skills.md#collection-and-path-migration)。

### 支持状态与替代方案

reference 表格明确区分 **支持（supported）**、**部分支持（partial）**、**未证实（unverified）**、**不支持（unsupported）**。部分支持必须说明哪些行为可用、哪些受限；部分支持、未证实和不支持的条目都提供可执行的替代方案。`native` / `compatibility` 表示读取机制，Repo Support 单独表示 `ap` 能否管理，详见 [状态定义](./docs/reference/index.md#support-labels)。

| 用户级共享资源 | 支持范围与限制 | 替代方案 |
| --- | --- | --- |
| `skills` | 广泛支持；Cursor 的用户共享 skills 只在本地读取，OpenClaw 依赖默认 state 目录 | 使用工具官方的原生 skills 目录；Cursor Cloud 的个人 skills 使用 `~/.cursor/skills` |
| `agents` | goose/Kimi 明确支持；其他工具使用原生布局或尚未证实共享读取 | 使用原生 agent 定义；Junie 使用 `~/.agents/*.md`，Codex 使用 `~/.codex/agents/*.toml` |
| `AGENTS.md` | Kimi/Cline 明确支持；Codex/Claude/agy 用户候选在限定实测中未观察到，Qoder 用户测试被阻挡 | 使用工具的原生指令文件或设置入口 |
| `rules`、MCP、hooks、settings | 尚未证实通用的用户级共享读取机制 | 使用原生配置；Antigravity 用户 rules/MCP/hooks 使用 `~/.gemini/config`，CLI 偏好使用 `~/.gemini/antigravity-cli/settings.json` |
| `commands`、memory、workflows | 尚未证实通用共享目录；Codex 旧 custom prompts 与 Antigravity 旧 workflows 已停用，具体客户端/版本边界见 reference | 使用原生命令、指令与记忆机制，或将可复用 workflows 迁移为 skills |
| `plugins` | 部分支持：市场目录、已安装插件的 skills 与插件包发现是不同机制 | 通过对应工具的插件管理器安装并启用，或在原生位置分别配置组件 |


工具官方读取路径和本仓库实际写入路径已分别记录在 [reference 索引](./docs/reference/index.md)、[skills 兼容性表](./docs/reference/skills.md#cross-tool-discovery-audit)、[agents](./docs/reference/agents.md)、[commands](./docs/reference/commands.md)、[rules](./docs/reference/rules.md) 和 [MCP](./docs/reference/mcp.md) 中。其中：

- Codex skills 当前写入 `.agents/skills` / `~/.agents/skills`；项目 MCP 使用受信任项目的 `.codex/config.toml`，用户 MCP 尊重 `CODEX_HOME`。
- OpenCode skills 默认使用共享目录，`--native` 选择 `.opencode/skills` / `~/.config/opencode/skills`；agents 和 commands 保持原生目录。MCP 使用 `opencode.json[c]` 下的原生 `mcp`，已有 JSONC 优先于 JSON。
- Antigravity 使用当前项目和用户 skills、rules、MCP 目录；官方旧 workflows 截止日期之后，commands sync 拒绝新写入，应使用 `ap commands migrate` 和 skills sync。
- Claude 全局文本条目使用 `~/.claude/CLAUDE.md`；Cursor 使用 User Rules 存储。Claude 与 Antigravity 模块化规则单独使用原生 rules 目录。
- Qoder/QoderCLI 的 rules 同步写入项目文件 `.qoder/rules/agent-plugins-global.md`。

### 本机实测

[2026-11-06 实测记录](./docs/reference/validation.md)分别验证 AP 输出、客户端原生配置和 AP 产物的实际消费。覆盖 47 个操作、8 个适配器的 284 项产品检查全部取得预期结果，不代表所有客户端都能读取每种产物。四个 CLI 的项目集成在 42 项中取得 39 项确定结论；agy glob 正文和 Qoder rule 正文仍未决。原生测试还保留了两个 Codex 引号命令策略失败样例。GUI/IDE 不套用 CLI 结论。

使用 `bun run test:clients --plan --all --layer product,native,integration --scope user,project` 只读查看完整计划。运行方法、证据要求、代理选择与清理恢复见[探针说明](./scripts/client-probes/README.md)。此次文档更新不改变程序默认值。

### Rules 兼容性

- Cursor、Claude Code、Antigravity 在文档支持的 scope 中同步与收集原生模块化规则；local 操作不会访问全局存储。全局文本条目仍为增量合并，删除需要目标 `rm`。
- Qoder/QoderCLI local sync/collect 支持递归原生规则和受管项目文件，按实际 Markdown 内容核对 sidecar，删除时同时失效两者。Antigravity 使用原生 `trigger` 元数据；不能保真的触发语义转换会被拒绝，包括将手动规则改成自动触发。
- Codex 的 `.rules` 是执行策略，不支持 prompt-rule 转换。替代方案：prompt 指引写入 `AGENTS.md`，执行策略直接使用 `.codex/rules/*.rules` 的原生语法。
- `agents` 只支持 skills；rules 应选择支持该操作的原生 target。OpenCode 不支持当前目录形式的 prompt-rule 转换，替代方案是 `AGENTS.md`、`~/.config/opencode/AGENTS.md` 或配置中的 `instructions` 导入。

## 配置与状态文件

- 配置：`$APG_HOME/config.json`
  - 每个 target 的 `defaultScope`（local/global）
  - 每个 target 的 `include`（要同步的 skills；支持 `["*"]` 表示全部）
  - 每个 target 的 `includeCommands`（要同步的 commands；支持 `["*"]` 表示全部）
  - 每个 target 的 `includeRules`（要同步的 rules；支持 `["*"]` 表示全部）
- 状态：`$APG_HOME/sync-state.json`
  - 按 target、scope、项目和实际物理目的地 binding/version 记录 hash；旧 v1 状态可读取，新目的地不会复用旧目录的同步基线。

MCP 读取、解析或结构校验失败时停止操作，不会将现有配置当成空文件覆盖。Codex、Antigravity、OpenCode 原生转换支持 STDIO 与 Streamable HTTP，并保留已有非受管选项；JSONC 注释及无关 TOML 配置与注释保留，不支持的 inline TOML MCP 布局明确报错。`ap mcp collect --legacy` 只导入旧 adapter 目录，不向旧目录写入。

## 冲突策略

- `sync` / `collect` 都会对比目录内容 hash
- 冲突时：
  - 非交互环境：需要 `--force`（否则会报错退出）
  - 交互环境：会提示选择 `overwrite / backup / skip / keep both ...`
