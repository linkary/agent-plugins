# 本机客户端加载探针

验证本仓库的 47 个管理操作、8 个输出适配器，以及实际安装客户端对十类配置的消费。测试分为 `product`、`native`、`integration` 三层；普通 `bun test` 不启动真实 AI 客户端。完整边界与证据契约见 [测试设计](TEST-DESIGN.md)，实际预声明用例用 `--plan` 查看。

## 运行

在仓库根目录执行：

```sh
# 只读盘点与计划，不启动 AI 客户端，不创建测试配置
bun run test:clients --list
bun run test:clients --plan

# 查看全部三层的固定覆盖分母
bun run test:clients --plan --all --layer product,native,integration --scope user,project

# 实跑 47 个管理操作和 8 个适配器；所有配置写入临时 APG_HOME/项目
bun run test:clients --layer product

# AP 真实生成的产物交给已安装客户端消费
bun run test:clients --layer integration --target claude,qodercli

# 默认仅测试一次性 Git 项目
bun run test:clients --target codex,claude,qodercli,agy

# 同时测试真实用户目录与一次性项目，客户端串行运行
bun run test:clients --target codex,claude,qodercli,agy --scope user,project --allow-user-fixtures

# 缩小范围；qoder 是 qodercli 的别名
bun run test:clients --target claude --suite rules,skills --scope project

# agy 通过本机系统代理；仅对子进程生效
bun run test:clients --target agy --proxy system

# 明确测试扩展功能
bun run test:clients --target claude,qodercli --suite commands,agents,hooks,plugins,settings

# 恢复异常中断留下的文件事务（正常退出自动清理）
bun run test:clients --recover /absolute/path/cleanup-journal.json
```

`--all` 选择全部已声明 CLI 驱动，未安装目标也保留在分母中。默认 suite 包含 memory、rules、skills、mcp、commands、agents、hooks、plugins、settings、workflows；未实现的能力明确显示 `missing-implementation`，不会静默略过。盘点中的其他 CLI 和桌面应用列入 `notRun`，不套用同品牌 CLI 结果。`--output` 指定报告目录，默认 `.client-probe-reports/`，该目录不加入 Git。

退出码：`0` 表示本次所有**预声明用例**都有确定观察；`1` 表示断言、驱动、版本稳定性或清理失败；`2` 表示存在未实现、未运行、未安装、blocked/inconclusive 或未声明的观察；`130` 表示中断。`not-observed` 可以是有效的负向观察，不代表产品支持该位置。schemaVersion 2 报告单列 declared / implemented / executed / resolved，不以测试条数冒充功能覆盖。

macOS 上 agy 默认读取 `scutil --proxy` 的 HTTP(S) 设置；其他客户端默认继承环境代理。`--proxy system|environment|direct|<URL>` 可明确选择。系统未配置 HTTP(S) 代理时，system 模式报错，不隐式直连。代理只传给本次子进程，报告仅记录主机、端口和是否包含认证，隐藏账号密码；loopback 本地响应器始终列入 NO_PROXY。此机通过 `127.0.0.1:7890` 已验证 agy SUCCESS，之前的直连 403 不能据此判定账号长期无资格。

## 怎么证明生效

每次运行生成随机 run ID、每个来源独立的标记、独立物理文件、MCP 返回 nonce。标记只写进待测资源；不能预先出现在提问里。MCP nonce 只有工具实际返回后才应出现在客户端的工具结果中。

| 阶段 | 所需证据 | 不能推出的结论 |
| --- | --- | --- |
| discovery | 原生目录、配置解析结果或加载事件 | 正文已经注入、规则已经执行 |
| context | 实际组装请求或客户端导出的模型输入里出现正文标记 | 真实模型一定遵循该指令 |
| activation | 匹配文件操作后加载条件规则，或 Skill 调用后展开正文 | 其他操作类型同样生效 |
| execution | 客户端工具结果 + MCP 服务端调用记录及返回 nonce | 默认连接、授权流程已经验证 |
| refresh | 改动或删除资源后再次检查 | 未测过的同会话 watcher 生效 |

读取文件的系统调用、`skills list`、模型说“我读过了”分别是不同强度的证据。框架不以模型自述或目录存在作为成功依据。缺席结论要求同轮原生正向对照成功；正向对照失败则标记 inconclusive/blocked。

`observed` 是**该行场景的观察成立**。例如 `unmatched-read-control` 的 observed 表示不匹配规则保持缺席，不表示该规则被加载。同名 skill 未被选中也不能解释成目录不受支持。

## 驱动与观测边界

| 客户端 | memory / rules | skills | MCP |
| --- | --- | --- | --- |
| Codex CLI | `debug prompt-input`；实际 execpolicy 加载路径；显式 `execpolicy check`；本地 Responses turn 中的真实 `exec_command` 允许/拒绝结果 | `skills/list`、输入目录项、删除/修改后 `forceReload`；先发现资源，再以显式 skill 输入观察实际请求中的正文 | 有效配置、同一临时线程状态、直接工具调用与 nonce |
| Claude Code CLI | 本地 Anthropic 协议响应器捕获实际请求；可用时使用 InstructionsLoaded；Read 匹配/不匹配条件 | 原生目录、正文展开、同名选择、新进程更新 | 原生 `mcp get`；随后仅对已发现服务作隔离连接/调用 |
| Qoder CLI | InstructionsLoaded + SessionStart 正向对照；固定工具响应触发 Read 条件规则 | 原生目录、配对 Skill 结果、属于测试会话的 user supplementary 正文标记 | 原生 `mcp get`；隔离调用及返回值核对 |
| agy CLI | 严格解码的模型输入；always-on 正文与条件规则基线；精确允许一个文件的实际 Read 后测 glob 命中/不命中 | 描述与正文分开查找；slash 调用后在解码输入中验证正文 | 原生配置握手；精确允许自有工具后核对服务端调用、RESULT nonce 和模型输入中的 TOOL 消息 |

重要差异：

- Codex 的 `.rules` 是命令执行策略，不是 Claude/Qoder 的 Markdown prompt rules。显式 `--rules file` 评估成功不等于自动加载或实际命令被拦截，因此分别报告。
- Codex 的目录/配置检查使用原生 app-server 或 prompt export；正文、子 agent、运行时策略和 hook 检查会启动真实 app-server turn，提供方为本地固定 Responses 响应器，不调用真实模型。自定义 agent 必须返回 child ID，并在独立 child 请求的指令字段中出现正文标记。运行时策略使用配对工具结果、允许命令的 nonce/argv 和原生拒绝正控；普通与 shell 引号拼写分别报告，单个样例不外推全部策略语义。
- Codex 只为临时工作区启用项目信任，常规场景进程级关闭已有 hooks、MCP 和插件。项目 hook 执行先关闭所有非本轮命令，再用 `hooks/list` 复核每个启用项归属；仅随后在 `thread/start.config` 设置本次线程的 `bypass_hook_trust`，以 recorder 与 hook 事件确认执行，不写持久信任。user hooks/plugins/settings 消费仍有明确的实现缺口。
- Claude 使用本地固定 API 响应，关闭用户插件；已有 hooks 时关闭 hooks，以实际请求内容作证。它验证客户端加载、注入和协议执行，不验证真实模型遵循程度。MCP 原生发现与 strict 配置下的执行是两个独立阶段。
- Qoder 的确定性执行使用**已核实版本和实现指纹**支持的内部 fake-response 接口。不匹配版本/指纹或可能回退真实推理的响应格式直接 blocked。不会通过伪造 assistant 文本证明正文加载。
- agy 保留真实提供方，模型请求与工具选择需要后端和可用网络；请求失败不等于资源未发现。上下文只解码已核实 schema 的 `chat_model.system_prompt` 和允许来源的输入消息字段，排除 debug/config/index、生成响应及 assistant 历史；解码失败不会退回原始字节搜索。MCP/file nonce 进一步要求出现在 TOOL 输入字段中。
- agy 的基线仍使用 strict 权限。独立执行场景仅允许一个精确文件或一个自有 MCP 工具，禁止写入、命令、URL 等其他工具；当前 1.5.2 文件读取通过 `read_file(Path)`，另由自有 `PreToolUse` guard 核对绝对路径，再以文件 nonce 证明实际读取。model-decision 使用单独任务描述，提示中不放规则路径或正文标记，必须观察到客户端自主选择规则文件、实际读取和正文进入输入；不能用显式指定路径的 glob 测试代替。模型未执行该操作、解码失败或正控缺失都保留未决。未知启动扩展会阻挡测试；已逐项核验命令、脚本/helper 哈希和本机 socket 的 Otty 生命周期 hook 可以保留，并明确报告 `existing-observational-hooks` 模式，不冒充无 hook 基线。
- 四个 CLI 都保留实际 `HOME`，Codex 保留实际 `CODEX_HOME`。这是对真实用户资源发现的测试，不用改 HOME 后得到的结果替代它。
- 每个客户端运行前后记录版本和入口文件 SHA-256；运行中更新会使该次结果失败。agy 子进程使用官方的 `AGY_CLI_DISABLE_AUTO_UPDATE=true`，不修改全局设置，仍保留前后校验（[官方说明](https://antigravity.google/docs/cli/troubleshooting/)）。入口脚本的 hash 不等于所有传递依赖的完整供应链快照。

扩展能力也按具体观察器划界：Codex commands 通过真实 TUI 的 `/pwd` 正控、原命令的精确拒绝，以及旧 `/prompts:` 拼写的精确拒绝或未经展开的原样文本来观察，并以版本 0.167.0 和[官方移除说明](https://github.com/openai/codex/issues/15941#issuecomment-4139904931)限定结论；原样文本分支必须来自自有线程、只有一个 text 输入且完全等于本轮旧拼写；所有 turn 都被 RPC 桥拦截，provider 请求必须为零。RPC 桥强制临时会话，失败时保留 blocked，不用 skill 正控代替。Codex 插件安装后激活仍缺观察器。Claude 的命令正文/参数、agent 选择/child dispatch、hook 效果和 settings 环境值分别测量；Qoder 的命令预处理/参数/新进程刷新/同名选择、agent 选择/真实 `Agent` 委派、Read hook 效果和 agent settings 工具集效果分别取证。Qoder 的 Agent 委派成功不冒充已捕获 child prompt。agy 扩展涵盖 slash 正文、agent 目录与 `--agent` 正文、PreInvocation recorder、插件目录/manifest 禁用状态和 slash-disable 设置；这些不能代替独立子 agent 执行、全部 hook 事件或完整 settings 优先级测试。agy commands 目录缺席没有同族正控时保持 inconclusive；仅显示全局资源的 catalog 不能否定项目资源被运行时发现。

已有用户 hooks 的处理依客户端而异：Claude 的原生 user hook 场景受现有配置阻挡时保持 blocked，单独的显式 settings runtime 不是替代结果；Qoder user 会话存在无法安全隔离的 hooks/plugins 时也保持 blocked。项目隔离会话成功不等于未改动的用户默认会话成功。

## 实际覆盖与尚未覆盖

已实现的主轴：用户/项目、原生/`.agents` 候选位置共存、独立标记、正向对照、条件规则匹配/不匹配、部分 skill 正文/同名/刷新、MCP 发现/握手/执行、版本变化和清理验证。具体可测阶段由上表和每行报告决定。

以下不应从现有结果外推：

- 原生根完全不存在时才启用的共享根后备机制；当前主要是共存测试。
- 父子目录继承、导入、额外工作区、软链资源、大小写、忽略/信任的全部组合。
- Claude 的 Write/Edit/Bash 条件触发、同会话热更新；Codex 插件激活和非受检版本的 TUI 行为；Qoder 同会话热更新及未单列的跨 user/project 优先级组合。已实现的正文、运行时策略、同名与刷新观察仍只覆盖其预声明场景。
- 真实模型在多轮对话中遵循规则的成功率。
- GUI/IDE、远程会话、托管企业配置、所有 MCP 传输和默认交互授权。
- 独立 GUI/IDE 观测器仍不能由 CLI 结果替代。commands、agents、hooks、plugins、settings 的具体已实现范围与未决项目以 `--plan` 和本次报告为准；显式 plugin-dir 加载不等同于原生插件根的自动发现或全局安装生命周期。

要增加场景，应先定义可观测事件、正负对照和清理归属，再增加驱动检查。新产品版本的变化应保留为新的观察，不自动把 `not-observed` 升格为“永不支持”。

## 清理与隐私

- 唯一全局锁防止多个探针同时修改用户目录；各客户端串行运行。
- 普通新文件拒绝覆盖；JSON/JSONC 只增加独立键；文本只追加独立片段。
- 配置原文、权限、预期内容哈希在私有临时目录的 journal 中备份。写入采用同目录临时文件、完整写入和原子发布；保留原有逻辑软链，拒绝已有硬链接等无法保证语义的情况。
- 恢复时校验内容；并发无关 JSON 修改尽量保留，仅移除自己的键。自己的内容被他人改动、路径被换成软链等情况保留文件和 journal，报告冲突。
- SIGINT/SIGTERM 触发清理；`--recover` 先拒绝仍活跃的 runner，再处理残留。断电、SIGKILL 后需使用报告/锁中指向的 journal 恢复。不能证明归属的内容不强删。
- 进程 journal 记录 PID、内核出生身份、boot ID、用户、session 和进程组，不记录环境或命令正文。恢复前重新核验，避免 PID 复用时误杀。已退出的组长留下的子进程若无法确认归属，会保留并报冲突；不能宣称自动清理了这种情况。
- 只删除可证明属于本次工作区的会话/缓存。客户端可能向共享诊断日志追加内容；不能安全剥离的共享日志会保留并在 notes 说明。这不是全机字节级回滚。
- `--no-session-persistence` 不保证没有使用计数。统一清理器覆盖 Claude `skillUsage`、`pluginUsage`（含本地插件的 `@inline` 键）和 Qoder `~/.qoder/skill-usage.json`，仅移除本次运行新建的 `ap-probe-${runId}-` 键，保留原有同前缀键和并发无关数据。
- 在启动客户端前，usage 清理器把文件是否存在、已有的本次前缀键名写入私有快照并由 journal 登记，不保存计数值或其他用户键。正常收尾删除快照；SIGKILL 后 `--recover` 先核验快照归属、权限和内容 hash，再恢复 usage，最后清理其他文件。只有基线证明文件原先不存在、当前根对象为空且 inode/内容复核通过时才删除空文件。恢复失败保留快照与 journal；这项能力不扩大为任意客户端元数据的完整恢复。
- Qoder 的独立诊断目录通过运行前缺席、manifest 的精确工作区和身份字段、目录及文件复检确认归属后清理。硬杀前未登记的随机名日志，以及 agy 未登记的会话/共享索引，不能由通用 journal 完整重建；参见 [agy 清理边界](drivers/agy-cleanup.md)。
- 报告只保留测试标记的命中、路径、状态、版本等摘要；完整 prompt、API 请求和配置备份在正常清理后不保留。私有 journal 在冲突时可能含配置原文，不应上传。
- 测试过程不安装/升级客户端，不修改全局默认权限，不把真实用户 token 写入报告。

## 验证探针本身

```sh
bun test tests/client-probes-*.test.ts
```

单测包含配置并发修改、精确恢复、真实子进程 SIGKILL 后的 usage 恢复、快照篡改拒绝、崩溃后幂等恢复、协议格式、日志脱敏、输出上限、超时及证据误判。单测中的假客户端只验证框架判断逻辑；只有 `test:clients` 生成的现场报告才是本机产品行为证据。
