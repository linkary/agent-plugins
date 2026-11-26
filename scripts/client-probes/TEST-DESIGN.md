# 配置与资源消费的验证设计

## 范围和三层证据

本仓库实际管理 skills、agents、commands、rules、MCP 五类资源，共 47 个子命令操作、8 个目标适配器。文档还描述 memory、hooks、plugins、settings、workflows；这五类需要客户端消费验证，不应伪造不存在的 AP 管理命令。`agents` 指 custom subagents，`AGENTS.md` 属于 memory。

| 层 | 被测对象 | 独立断言 | 不能推出 |
| --- | --- | --- | --- |
| product | 编译后的 Node AP CLI | 真实退出码、输出路径/格式/正文、dry-run 不写、冲突保护、幂等、collect/rm/migrate 后文件状态 | 客户端读取了产物 |
| native | 本机原始客户端 + 手写独立测试配置 | 原生目录、实际请求、加载事件、工具返回或独立副作用 | AP 能生成同样有效的配置 |
| integration | AP sync 实际产物 → 原始客户端 | 保留原产物哈希，通过客户端解析、加载、展开或执行取证 | 其他目标/版本/启动模式同样有效 |

产品层详细矩阵见 [PRODUCT-COVERAGE.md](PRODUCT-COVERAGE.md)。集成层不能把 AP 原始 commands 迁移成 skills 后，冒充原 commands 可消费；迁移后的能力必须单列。产物描述与正文使用不同标记，目录元数据不能被误认为正文注入。

AP 的 `agents` 共享目标也是真实产物来源：同一个 `.agents/skills` 产物分别交给 Codex、Claude、Qoder CLI 和 agy。每个消费者都有独立 discovery/activation 契约、版本和文件哈希证据；不能以其中一个客户端成功替代其余三个，也不能只验证原生目录后推断默认共享目录可用。

## 十类资源的证据要求

| 资源 | 必需测量 | 正负对照与生命周期 |
| --- | --- | --- |
| memory | 原生 instruction file / `.agents` 文件的实际初始模型输入 | 每个候选文件独立标记；同族正控；未加载不能由模型自述判断 |
| rules | always-on 正文、条件目录、匹配和不匹配文件操作、显式策略与自动策略 | Read 命中/不命中；手动/model-decision 单列；Codex execpolicy 与 prompt rules 分开 |
| skills | 目录项、显式工具调用、正文展开、同名选择、更新和删除 | description/body 分离；每个来源独立；同会话 forceReload 和新进程刷新分开 |
| MCP | native config、initialize/tools/list、tools/call 及独立 nonce | 不存在配置、已有原生正控；显式 strict config 执行不能替代原生发现 |
| commands | slash 目录、参数替换、正文展开、同名选择、禁用和刷新 | 参数与正文分别标记；独立预处理副作用或实际请求；不靠 assistant 回显 |
| agents | 自定义 agent 注册、选中后的 system prompt、独立 child request | 按协议关联 parent tool ID、child ID/请求或配对工具结果；注册不等于委派，委派成功不自动等于 child 正文已取证 |
| hooks | 事件、matcher 命中/不命中、allow/deny 的真实效果 | 自有 recorder、工具调用 ID；Read deny 错误且无 nonce，allow 返回 nonce；关闭与修改后复验 |
| plugins | manifest、namespace、组件加载、禁用与修改后的变化 | 显式本地 package 与原生安装根分开；不安装第三方依赖充当正控 |
| settings | native/shared 来源、user/project/local/flag 优先级、实际行为 | Claude 以唯一无敏感值 env 的工具返回取证；Qoder 以 agent 工具集变化取证；Codex 有效配置层、agy slash-disable 分别单列，不冒充完整行为/优先级覆盖 |
| workflows | 现行入口的真实消费或明确淘汰证据、旧产物导入/迁移 | AP 已拒绝新增旧 workflows 写入；迁移产物另验，不能外推旧工作流仍可运行 |

## 固定分母与结果

`contracts.ts` 在启动之前校验唯一 caseId、目标、scope、source、阶段与证据要求，观察结果还必须匹配目标、layer、origin 和 scenario。`native-cases.ts` 按固定候选路径声明基础用例；扩展驱动和产品矩阵也先声明再运行。未发出的行保留 `not-run`；缺 adapter 保留 `missing-implementation`。相同 family 的另一路径、scope、层或阶段不能代替缺失用例。

状态区分：`observed`、`not-observed`、`not-applicable`、`failed`、`blocked`、`inconclusive`、`missing-implementation`、`not-run`、`not-installed`。未安装客户端不影响 product writer 测试。`not-applicable` 必须有具体能力证据，不能用来掩盖缺实现。声明外观察不计入覆盖成功。

默认的 native 场景是原生与共享根同时存在。共享根后备、父子继承、导入、软链、额外工作区、信任策略等组合必须逐项增加独立契约后才能声称覆盖；当前框架不会从共存结果推断全部组合。GUI、企业托管和远程会话是独立 surface，不套用本地 CLI 结论。

## 当前客户端观察器

- Codex 使用原生 app-server 目录/配置协议与 `debug prompt-input`，并通过本地固定 Responses 提供方运行实际 turn。skill 先由目录发现，再作为显式 skill 输入检查请求正文；agent 以 `spawn_agent` 返回的 child ID 和独立 child 指令标记证明委派；execpolicy 以真实 `exec_command`、允许/原生拒绝正控和配对结果测量。普通与 shell 引号拼写单列，允许正控必须返回预期 nonce 和 argv。项目 hook 先逐项禁用非自有命令并复核目录，再用本线程 `bypass_hook_trust` 配置执行 recorder，不写用户持久信任。
- Claude 的本地 Anthropic 响应器捕获实际请求标记，child 请求另按 system marker 路由并关联 parent tool ID。命令正文和参数、Skill 展开、hook 的匹配/拒绝效果、settings 的实际环境值返回各有独立证据。已有 user hooks 无法隔离的原生来源仍 blocked，显式 settings runtime 不替代来源发现。
- Qoder 使用核实版本与实现指纹后的固定响应队列，观察原生目录、InstructionsLoaded、命令预处理以及配对的 Skill/Agent/Read 工具结果。子 agent 的 task_started 与成功 Agent 结果证明委派，但不声称已捕获 child prompt。原生 MCP 发现与 strict 配置下的隔离工具执行分开报告；存在未隔离用户扩展的 user 会话不会套用 project 成功结果。
- agy 保留真实提供方，通过已核实 protobuf schema 从本地 SQLite 解码 `chat_model.system_prompt` 与允许来源的输入消息；debug/config/index、生成响应和 assistant 历史不计入证据，无 raw-text 后备。基线 strict；动态 glob 测量以精确文件权限和 PreToolUse guard 限定自有文件路径，MCP 测量仅允许自有 server/tool。二者都要求 nonce 出现在解码后的 TOOL 消息中；只握手、模型自述或文件路径回显均不足以证明执行。macOS 默认 system proxy，其他模式由 `--proxy` 明确选择；网络失败和发现失败分别报告。

agy 的 model-decision 另有任务选择观察器：不匹配任务的基线只出现规则描述；匹配任务提示省略规则路径和正文；只有自主选择后的精确规则读取、TOOL nonce 和正文输入都成立才通过。glob 的实际文件读取与规则正文注入分别报告，读取成功不能代替规则激活。

已实现观察器不等于完整支持声明。Codex TUI 有明确的就绪、`/pwd` 正控、原命令精确拒绝和旧 `/prompts:` 拼写观察要求；后者允许真实拒绝或自有线程中完全未展开的单条原样文本，任何 turn 都在 provider 前拦截。终端通过 Ctrl+E → Ctrl+U 清空未知命令恢复的草稿，并持续响应 PTY 查询；未满足证据要求时保持 blocked；插件激活及 user hooks/plugins/settings 仍有实现缺口。agy 的 `--agent` 正文不证明 child dispatch，manual 激活、全部 hook 事件和 settings 优先级也不能由现有场景代替。显式本地 plugin-dir、插件目录或 manifest disabled 状态不等于原生插件根自动发现、全局安装或组件执行。未声明的组合属于后续覆盖需求，不能因为当前用例全部有结果就称十类功能完全覆盖。

## 隔离、运行和清理

产品层仅使用临时 APG_HOME 和 Git 项目，不改 HOME/CODEX_HOME。客户端层保留真实用户根；user fixture 需显式选中并允许，project 会话也可能产生用户目录中的客户端元数据。会执行已有扩展而无法隔离的场景明确 blocked。Codex/Claude 使用本地固定 API 响应器，Qoder 使用已核实的内部响应队列；agy 使用真实后端和本机代理。网络成功、MCP 握手、上下文加载、工具执行是不同观察。

每次记录版本、入口哈希和清理结果。只保留脱敏证据，删除临时请求、日志、配置备份、专属会话/缓存和进程。并发修改或无法证明归属时保留恢复 journal 并报告冲突。报告写入失败也必须释放已完成清理的临时根和锁。

Qoder 1.1.81 的 Skill 正文不在普通工具结果中。本框架仅对技能调用的一次会话启用临时 persistence：预登记随机 UUID 和本轮独占 workspace transcript 路径，稳定读取该普通文件，再验证同 session 的 `isMeta` 用户补充消息及其关联到成功 Skill 结果的 parent 链。正文只在内存中比较，报告保留布尔摘要，最后清理整个已证明归属的目录。不假设 `transcript_mirror` 必然发出，不扫描用户其他会话，也不让 commands 测试沿用持久化。

Claude skillUsage/pluginUsage 与 Qoder skill-usage 的基线在客户端启动前持久化为私有、journal 登记的独立快照，只记录是否存在和已有 `ap-probe-${runId}-` 前缀键名。runner 收尾或 `--recover` 都先停自有进程，再验证仍待处理的快照归属/hash 并删除新增计数，最后执行文件清理；失败时保留恢复基线。已有计数和并发无关键不回滚；新建文件只有清理后为空且 inode/内容复核通过才恢复为不存在。真实子进程 SIGKILL、清理中断重入、快照篡改/未登记拒绝均有回归测试。

usage 的持久恢复不代表全部客户端状态都可回滚。无法证明归属的共享诊断日志保留；Qoder 尚未登记的随机名运行日志，以及 agy 硬中断前尚未登记的会话/共享索引不能由通用 journal 完整恢复，详见 [agy 清理边界](drivers/agy-cleanup.md)。GUI/user hooks/缺失观察器也不会因文件清理成功而升级为测试成功。

```sh
bun run test:clients --plan --all --layer product,native,integration --scope user,project
bun run test:clients --layer product
bun run test:clients --all --layer native --scope user,project --allow-user-fixtures
bun run test:clients --layer integration --target claude,qodercli
bun run test:clients --target agy --proxy system
```

普通单测只验证判断逻辑和隔离机制。现场行为结论必须引用本次真实客户端报告；增加单测数量不能修复现场覆盖缺口。
