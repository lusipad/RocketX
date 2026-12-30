# 更新日志

## v0.63.0 - 2026-12-31

### 三空间概念收敛、视觉减重与中性石墨配色

- 精简主导航与全局认知模型（`NavRail.tsx`、`stores/ui.ts`、`kernel/runtime.tsx`、`commandPaletteRegistry.ts`、`QuickSwitcher.tsx`）：一级空间收敛为「工作 / 消息 / 员工」三核心空间加「全局总管家」与「设置」，彻底移除左侧「更多（`•••`）」二次折叠菜单，搜索（`Ctrl+K`）、专注、对话总管家、快捷键、设置与连接/退出全部平铺一步直达；员工待关注/待否决计数收敛至「员工」徽标，旧 `autopilots` 持久化路由平滑迁移至 `team`。
- 统一「工作」空间事实与时间总览（`WorkPanelPage.tsx`、`WorkSpaceBoard.tsx`、`CalendarPage.tsx`、`TodoDialog.tsx`）：保留「收件箱 / 我的工作 / 全部工作 / 看板 / 日历 / 正在运行 / 项目 / 外部数据源 · Azure DevOps」，物理删除文档、表格/泳道/甘特图、工作流配置与唤醒记录等冗余重型界面（删除 `DocsPage.tsx`、`WorkAdvancedViews.tsx`、`WorkflowConfigDialog.tsx`、`WorkWakeupsPanel.tsx`）；日历升级为统一时间总览，在月视图格子与日程栏同步聚合日程、待办、带截止日期的工作卡（自动去重）与 ADO 截止日期；消息右键标记待办复用统一账本并同步刷新工作视图；0 条工作项时自动收起筛选栏呈现简洁引导。
- 合并「团队」与「自动化」为统一「员工」空间并去堆砌（`TeamPage.tsx`、`ButlerRoutines.tsx`、`SettingsPage.tsx`）：整合为「员工与引擎 / 自动巡逻 / 权限红线 / 技能与插件」四子视图，删除独立 `AutopilotsPage.tsx` 与 `SquadDetailDrawer.tsx`；采用 `max-w-3xl` 居中留白排版、员工卡片与滑动开关，用量统计按需弹窗查看，空定时任务收起空筛选与搜索框；Webhook 配置与投递日志移入「设置 → 高级扩展」按需懒加载（后端能力完整保留）。
- 全站切换为 Antigravity / Codex 风格中性炭黑石墨深色与锌灰浅色色板（`styles.css`、`workspace.css`、`preferences.css`），去除旧深蓝/藏青渐变色偏。

### 恢复经典 IM 聊天界面体验

- 恢复 `v0.61.0` 经典 IM 布局与质感（`MainPage.tsx`、`GroupFilter.tsx`、`ConversationList.tsx`、`Composer.tsx`、`MessageItem.tsx`、`messaging.css`）：桌面端「消息」页恢复常驻左侧主导航栏与独立可折叠分组栏（全部/未读/@我/收藏/私聊/多人/群组/团队/讨论/自定义拖拽分组），会话列表恢复清爽面板底色并在头部就地收纳「通讯录」与桌面「下载」入口（子页自带返回消息按钮），聊天区恢复全宽消息流、柔和气泡与贴底全宽输入栏（顶部工具栏 + 输入区 + 右下角发送按钮），同时完整保留群聊 `rcx-ui` 交互式卡片、键盘导航与窄窗返回支持。

## v0.62.0 - 2026-12-27

### Multica 四空间工作台、统一执行运行时与多视图协作

- 重构 RocketX 桌面壳层与四空间导航体系（`NavRail.tsx`、`SpaceSidebarShell.tsx`、`WorkPanelPage.tsx`、`TeamPage.tsx`、`AutopilotsPage.tsx`、`DocsPage.tsx`、`QuickSwitcher.tsx`、`FloatingChiefChat.tsx`）：收拢一级导航为「工作 / 消息 / 团队 / 自动化」并保持 Option 3 深海蓝侧栏与青白画布；新增可折叠/拖拽调宽的二级侧栏、跨空间全局命令面板（`Ctrl+K`）与可拖拽缩放的总管家浮窗（`Ctrl+Shift+J`），并在本地模式底栏直出「连接 Rocket.Chat」入口。
- 落地统一 SQLite 工作账本与实时执行运行时（`butler_ledger.rs`、`butler_worktree.rs`、`bot_webhook.rs`、`pi.rs`、`workRunExecutor.ts`、`workRunQueue.ts`、`workWakeupScheduler.ts`、`BotWakeupBridge.tsx`）：新增 `work_runs`、`work_run_events`、`work_comments`、`work_squads`、`work_squad_handoffs`、`work_labels`、`work_notifications`、`work_wakeups`、`work_dependencies`（带 Rust DFS 成环校验）、`work_projects`、`work_views`、`work_docs` 及 `work_doc_revisions`（乐观并发与版本回滚）；支持每卡串行锁、同卡同员工消息合并（Coalesce）、真实 Token/Prompt Cache 统计、实时纠偏（Steer）、隔离 `.git` 沙箱 worktree、项目 `localDir` 自动绑定与启动孤儿运行回收。
- 补齐 Multica 级工作与自动化体验（`WorkInboxView.tsx`、`WorkSpaceBoard.tsx`、`WorkAdvancedViews.tsx`、`WorkProjectDetail.tsx`、`WorkUnifiedTimelineView.tsx`、`SquadDetailDrawer.tsx`、`WebhookDeliveriesPanel.tsx`、`ButlerRoutines.tsx`、`ButlerPluginsPage.tsx`）：收件箱支持 `J/K/E/Shift+E/H/U/Z` 键盘流、暂缓/归档解耦与撤销栈、倒计时否决队列、员工主动发现建议及「一键转工作卡并开跑」；工作区提供列表/看板/表格/泳道/甘特多视图、批量操作、标签与自定义视图、子任务/依赖与条件唤醒、知识文档版本历史及小队主理人/直连双模式交接；例行任务新增连续 3 次失败自动熔断、静默跳过折叠与中断按钮，Webhook 支持 30 条投递日志与重放，本地技能扫描覆盖多 CLI 根目录。

### 零 Token 主动雷达默认开启、管家直连派单与 Intelligent UI

- 解耦纯 API 零 Token 雷达与后台 LLM 环顾（`workRemoteRadar.ts`、`botLookAroundRuntime.ts`、`AutopilotsPage.tsx`）：默认在「省 Token 模式（零后台 LLM）」下仍每 30 分钟纯 API 扫描 ADO/GitHub CI 失败、PR 待审与超期异常并推送到收件箱，零 LLM Token 消耗；定时 LLM 环顾与自动否决继续按需开启。
- 升级管家工作进度洞察与一键派单能力（`codexHostTools.ts`、`workRunDispatchBridge.ts`、`ChiefQuickActionBar.tsx`、`FloatingChiefChat.tsx`、`ButlerPage.tsx`）：`list_work_cards` 完整透出最新 `WorkRun`、未答复决策问题、条件唤醒、项目目录与主动发现列表；新增 `dispatch_work_card` 宿主工具让管家在对话中直接派员工开跑；在总管家浮窗与全屏管家页增加「进度体检 / 查漏补缺 / 帮我分担」快捷指令条及浮窗「对话 / 进度速览」零 Token 实时看板。
- 新增双层 Intelligent UI 与 Rocket.Chat 群聊 `rcx-ui` 零乱码附件通道（`lib/intelligentUi.ts`、`IntelligentUiView.tsx`、`IntelligentWidgetFrame.tsx`、`BotStructuredMessageCards.tsx`、`roomAiParticipantRuntime.ts`、`MessageItem.tsx`、`agent_bot.rs`、`packages/rc-client/src/types.ts`）：
  - Tier 1 声明式可组合界面（`rocketx-ui`）：支持网格、标签页、折叠面板、指标卡、进度条、可搜索排序表格、柱状/条形/折线图、时间线、实时工作卡列表与可勾选批量派单清单；发往 Rocket.Chat 群聊时自动转为 `rcx-ui` 附件，RocketX 端呈现完整交互组件并将点击回流至原消息 Thread，官方 Rocket.Chat 客户端自动优雅降级为干净可读摘要卡片，无任何 JSON/HTML 泄露。
  - Tier 2 内联沙箱动态画布（`rocketx-widget`）：仅限管家私聊与浮窗，严格 `iframe sandbox="allow-scripts"` 与 `connect-src 'none'` CSP 隔离，支持主题变量注入、自动高度适配与受限 `window.rocketx` 双向动作回调。

## v0.61.0 - 2026-12-13

### 管家引导页与默认关闭、低频省 Token 策略

- 新增管家首次使用引导页与可随时重开入口（`ButlerGuideSurface.tsx`、`stores/butlerGuide.ts`、`lib/butlerWorkspace.ts`、`ButlerPage.tsx`、`ButlerConversationHistory.tsx`）：首次进入管家自动介绍按需对话、简报汇总与规则护栏能力，提示当前 AI 引擎配置状态，并引导用户选择「仅手动触发（默认 · 零后台 Token 消耗）」或「低频定时巡检（省 Token）」；引导完成状态按账号隔离持久化并纳入桌面本地状态备份（`desktopConfigBackup.ts`）。
- 新增「AI 主动检查」总开关与低频调度控制（`ProactiveChecksControl.tsx`、`stores/proactiveChecks.ts`、`lib/botLookAround.ts`、`stores/butlerCognition.ts`、`proactiveLifecycle.ts`、`workRemoteRadar.ts`、`botLookAroundRuntime.ts`、`KetchupHomeSurface.tsx`）：默认关闭主动检查总开关（`enabled: false`），确保首次安装不产生后台静默 Token 消耗；默认采用低频巡检参数（主动环顾默认仅工作日每天一次 `mornings`，远端雷达默认 30 分钟且 0 Token，默认关闭后台感知 `ambientEnabled`、每日整理 `dreamEnabled` 与自动否决修复 `autoVetoEnabled`，后台感知冷却收紧至 15 分钟、日上限 8 次）；支持在侧栏直接暂停或自定义巡检频率与工作时段，暂停状态下简报页不再误报下次巡检时间，同时保留已交办 CI 修复的零 Token 通过收敛。

### 私人房间 AI 会话隔离

- 强化私人房间 AI 会话与总管家主对话的隔离边界（`lib/roomAiThreads.ts`、`ButlerPanel.tsx`、`stores/codexWorkspace.ts`、`botOrchestrationRuntime.ts`）：在聊天房间侧栏新建、恢复或发送私人房间 AI 会话时不再接管主管家当前会话，也不会改写用户当前选中的工作项目目录；对旧版本曾误记为默认会话的房间 AI 线程在派活时自动隔离另开管家会话，防止房间与主工作区上下文串线。

## v0.60.0 - 2026-12-12

### 总管家随包搭档、统一身份与记忆召回

- 为总管家新增六位可切换随包搭档及自定义配置（`PartnerChooser.tsx`、`PartnerAvatar.tsx`、`stores/partners.ts`、`lib/partners.ts`、`partner_packs.rs`、`resources/partner-packs/`），支持 `anime` / `clay` / `gouache` / `pixel` 多画风头像与按需读取随包工作方法，切换外观不触发模型调用；新增 `useChiefIdentity.ts`（`useChiefIdentity`、`useThreadChief`、`ChiefSpeaker`），让对话页、输入目标、后台巡检与 ACP 统一呈现当前搭档身份，同时保持其他普通助手配置与身份独立。
- 升级记忆自动召回与偏好确认闭环（`memoryAutoRecall.ts`、`partnerPrompt.ts`、`partnerTurn.ts`、`butlerMemory.ts`）：支持中英文混合查询检索（过滤虚词、保留技术标识符、精准匹配优先并严格遵守数量与字符预算），在账号切换及 A-B-A 代际变更时丢弃过期查询与召回计数；对话中识别显式称呼/偏好时仅提示一次，支持选择「只让当前搭档记住」或「所有搭档都记住」并在切换搭档时自动收起旧提示；清空账号记忆时同步清除搭档聊天偏好。
- 精简 AI 管家侧栏一级导航文案为「简报 / 对话 / 权限与规则」（`ButlerConversationHistory.tsx`），修复主导航选中项文字对比度并简化未配置模型时的引导提示。

### 简报待决生命周期、跨窗暂缓与 CI 雷达可靠交接

- 重构管家日常跟进与简报分拣体验（`KetchupHomeSurface.tsx`、`ketchupFeed.ts`、`ketchupActions.ts`、`stores/ketchupLater.ts`）：合并同一故障的重复提醒，清晰区分进展、待办与需要用户决定的事项，用具体结果与下一步解释提醒并保留截止时间、收件范围和原始依据；明确「跳过洞察仅知悉」不会误变为否决或负面学习，也不遮挡同卡新问题或真正授权请求；暂缓（稍后再看）支持刷新沿用到期时间、多窗口同步、跨账号隔离、到期主动唤醒及异常记录过滤，且权限、倒计时与不可撤销操作不可被暂缓。
- 加固主动环顾、CI 雷达投递与 ACP 交接（`botLookAroundRuntime.ts`、`botOrchestrationRuntime.ts`、`acpButlerWiring.ts`、`acpAgents.ts`、`codexWorkspace.ts`）：巡检生成摘要期间已被雷达重试恢复或收回的 CI 故障不再误打扰（下一提交失败仍正常浮出），CI 自动修复通知不遮挡同批独立授权请求；手动接手 CI 保留原会话与检查来源且仅在较新全部通过回执时记录通过；当 ACP 忙于现有任务或等待授权时保留简报待办、不打断原任务，空闲后仅发送一次并打开对应会话，手写回答保留问题上下文且成功前不消单。

### 工作列表交互打磨、注意力计数与搜索可见性

- 精确化导航与工作面板注意力计数（`workCardDigest.ts`、`NavRail.tsx`）：排除运行中、已取消/已完成、跨账号及已恢复的历史故障（仅当较新健康会话与有效当前验证一致时清除错误，多信号每张工作卡只计一次）。
- 强化工作上下文检索隔离与可见性（`workSearch.ts`、`WorkContextSearch.tsx`）：全局工作检索排除已取消卡片及其关联会话/链接/证据与含密钥字段，命中结果保留原标题与可解释的上下文摘要。
- 优化工作看板与列表行交互（`WorkKanbanBoard.tsx`、`WorkPanelRow.tsx`、`WorkStatusMenu.tsx`、`WorkInspectionStrip.tsx`、`styles.css`）：支持列表/看板/触屏下独立选择、切换状态与编辑进展说明而互不误触发，修复工作面板顶栏标签在 `52px` 头部中轻微溢出问题。

## v0.59.1 - 2026-12-11

本版与 `v0.59.0` 功能内容相同，是该版本可发布的修补：`v0.59.0` 在三平台桌面构建的 macOS Rust 单元测试中被 `pi::tests::bundled_pstack_entry_uses_only_the_bundle_and_its_own_disabled_paths` 拦下（macOS 临时目录 `/var` 软链至 `/private/var`，`enabled_bundled_pstack_entry` 对目录执行了 `canonicalize()` 而读取 `rocketx-disabled-skills.json` 时未规范化禁用路径），而 `v*` 标签受仓库不可变规则保护、不可移动或删除，因此按「版本即标签」约定在 `pi.rs` 中规范化禁用技能路径后以 `v0.59.1` 出号；`v0.59.0` 草稿 Release 已删除，未公开发布。

### 桌面总管家随包内置 `pstack` 工作方法与验证接续

- 随桌面端只读内置完整上游 [`pstack` `0.15.51`](https://github.com/cursor/plugins/tree/98e32c3e777d25ace5e11f97a2760ec77aad4a1b/pstack)（锁定提交 `98e32c3e777d25ace5e11f97a2760ec77aad4a1b`，配套 `resources/.gitattributes` 原字节保留、`THIRD_PARTY_NOTICES.md` 开源声明与全量文件 SHA-256 回归锁 `pstack-upstream.test.ts`），并将 `pstack/skills` 纳入 Pi 与 Codex 托管技能根目录。
- 新增 Rust `resolve_bundled_pstack_entry` 与前端技能开关同步（`pi.rs`、`proc.rs`、`AppServerController.ts`、`botProfiles.ts`、`codexWorkspace.ts`、`acpButlerWiring.ts`、`acpAgents.ts`）：对总管家 Pi 与 ACP 会话自动按需注入 `<rocketx_butler_pstack>` 方法策略（含 `steer` 追问及单技能禁用透传，并对软链祖先路径作规范化匹配），日常问题直接回答、工程调查或开发任务按需读取随包手册并严格遵守当前授权与权限边界；同时在历史回放、会话列表、预览摘要与本地扫描（`local_sessions.rs`、`pi_app_server.mjs`、`workspaceProjection.ts`、`AcpWorkspaceSurface.tsx`）中剥离内部策略包装，仅保留用户原文。
- 新增 `continue_work_verification` 宿主动态工具（`codexHostTools.ts`）：当用户明确将已关联工作卡从调查推进到真实核验时，按当前版本 CAS 补充可观测验收条件并将阶段推进至 `verifying`，严格受暂停/取消态与只读绑定约束。

### 工作巡检事实核对、原会话待决提取与工作区状态

- 新增绑定原会话与巡检事实引擎（`workPatrolFacts.ts`、`workConversationQuestions.ts`）：严格按绑定身份解析在办工作卡的原会话实时状态或历史记录（拒绝同名猜测，并在账号切换、换绑、推进轮次或需求版本变更时丢弃过期回执），优先提取未答权限请求或最新助手回复中明确交由人拍板的问题与停工原因（自动过滤代码块、引用、示例、自查、自答与敏感信息），并按当前版本逐项汇总有效通过与较新失败验证证据。
- 升级主动环顾与巡检编排（`botLookAroundRuntime.ts`、`botLookAround.ts`、`workSupervisor.ts`）：支持对在办工作卡执行事实巡检、待决桌面提醒带入工作标题、`ready_to_close` 结合验收事实核验、经核验雷达建议筛选（`selectVerifiedRadarSuggestions`）及账本不可用熔断保护；`acp_inspect_session` 统一复用 `readBoundWorkConversation`（默认读取 12 条）。
- 升级导入外部会话工作详情页（`WorkCardPortal.tsx`、`WorkCardConversationDecision.tsx`、`WorkCardPortalWorkspaceGit.tsx`）：在简报首屏直接呈现实时权限请求或原对话末轮提取的待决问题并一键直达原执行器，折叠展示工作区 Git 分支、未提交变更计数、前 3 条脏文件与 Diff 抽屉入口，去重与标题同名的占位目标/摘要；修复后台 `syncLiveSessionsIntoLedger` / `syncAcpSessionToLedger` 同步活跃 ACP 会话时将外部导入会话的 `origin` 覆写为 `rocketx_managed` 导致待决与工作区区块消失的竞态缺陷。

### 可复用工作方法试用实证门禁

- 强化可复用工作方法从「试用」到「授权为例行」的闭环门槛（`workMethods.ts`、`WorkMethodReuse.tsx`、`stores/routines.ts`、`work-method-verification.spec.ts`）：将原仅计建卡次数的 `trialRunsCompleted` 替换为绑定实际试用卡片的 `appliedWorkIds` 与 `hasVerifiedWorkMethodTrial` 实证校验，仅在至少一张关联试用卡凭自身有效验证证据完成结项后才允许授权为例行；对旧版缺少关联试用卡记录的已授权模板在加载时自动降级回试用态复验，并在工作卡方法复用面板中补充 `roomId` 作用域过滤。

## v0.59.0 - 2026-12-11

### 桌面总管家随包内置 `pstack` 工作方法与验证接续

- 随桌面端只读内置完整上游 [`pstack` `0.15.51`](https://github.com/cursor/plugins/tree/98e32c3e777d25ace5e11f97a2760ec77aad4a1b/pstack)（锁定提交 `98e32c3e777d25ace5e11f97a2760ec77aad4a1b`，配套 `resources/.gitattributes` 原字节保留、`THIRD_PARTY_NOTICES.md` 开源声明与全量文件 SHA-256 回归锁 `pstack-upstream.test.ts`），并将 `pstack/skills` 纳入 Pi 与 Codex 托管技能根目录。
- 新增 Rust `resolve_bundled_pstack_entry` 与前端技能开关同步（`pi.rs`、`proc.rs`、`AppServerController.ts`、`botProfiles.ts`、`codexWorkspace.ts`、`acpButlerWiring.ts`、`acpAgents.ts`）：对总管家 Pi 与 ACP 会话自动按需注入 `<rocketx_butler_pstack>` 方法策略（含 `steer` 追问及单技能禁用透传），日常问题直接回答、工程调查或开发任务按需读取随包手册并严格遵守当前授权与权限边界；同时在历史回放、会话列表、预览摘要与本地扫描（`local_sessions.rs`、`pi_app_server.mjs`、`workspaceProjection.ts`、`AcpWorkspaceSurface.tsx`）中剥离内部策略包装，仅保留用户原文。
- 新增 `continue_work_verification` 宿主动态工具（`codexHostTools.ts`）：当用户明确将已关联工作卡从调查推进到真实核验时，按当前版本 CAS 补充可观测验收条件并将阶段推进至 `verifying`，严格受暂停/取消态与只读绑定约束。

### 工作巡检事实核对、原会话待决提取与工作区状态

- 新增绑定原会话与巡检事实引擎（`workPatrolFacts.ts`、`workConversationQuestions.ts`）：严格按绑定身份解析在办工作卡的原会话实时状态或历史记录（拒绝同名猜测，并在账号切换、换绑、推进轮次或需求版本变更时丢弃过期回执），优先提取未答权限请求或最新助手回复中明确交由人拍板的问题与停工原因（自动过滤代码块、引用、示例、自查、自答与敏感信息），并按当前版本逐项汇总有效通过与较新失败验证证据。
- 升级主动环顾与巡检编排（`botLookAroundRuntime.ts`、`botLookAround.ts`、`workSupervisor.ts`）：支持对在办工作卡执行事实巡检、待决桌面提醒带入工作标题、`ready_to_close` 结合验收事实核验、经核验雷达建议筛选（`selectVerifiedRadarSuggestions`）及账本不可用熔断保护；`acp_inspect_session` 统一复用 `readBoundWorkConversation`（默认读取 12 条）。
- 升级导入外部会话工作详情页（`WorkCardPortal.tsx`、`WorkCardConversationDecision.tsx`、`WorkCardPortalWorkspaceGit.tsx`）：在简报首屏直接呈现实时权限请求或原对话末轮提取的待决问题并一键直达原执行器，折叠展示工作区 Git 分支、未提交变更计数、前 3 条脏文件与 Diff 抽屉入口，去重与标题同名的占位目标/摘要；修复后台 `syncLiveSessionsIntoLedger` / `syncAcpSessionToLedger` 同步活跃 ACP 会话时将外部导入会话的 `origin` 覆写为 `rocketx_managed` 导致待决与工作区区块消失的竞态缺陷。

### 可复用工作方法试用实证门禁

- 强化可复用工作方法从「试用」到「授权为例行」的闭环门槛（`workMethods.ts`、`WorkMethodReuse.tsx`、`stores/routines.ts`、`work-method-verification.spec.ts`）：将原仅计建卡次数的 `trialRunsCompleted` 替换为绑定实际试用卡片的 `appliedWorkIds` 与 `hasVerifiedWorkMethodTrial` 实证校验，仅在至少一张关联试用卡凭自身有效验证证据完成结项后才允许授权为例行；对旧版缺少关联试用卡记录的已授权模板在加载时自动降级回试用态复验，并在工作卡方法复用面板中补充 `roomId` 作用域过滤。

## v0.58.1 - 2026-12-09

### Windows 安装与卸载卡顿修复

- 重写 NSIS slim / full 安装与卸载钩子（`slim-installer-hooks.nsh`、`full-installer-hooks.nsh`）：以原生 Win32 `System::Call`（`CreateToolhelp32Snapshot` / `Process32FirstW` / `QueryFullProcessImageNameW` / `CompareStringOrdinal` / `TerminateProcess` / `WaitForSingleObject`，内置 10 秒总超时并显式排除安装/卸载器自身及非 `rocketx.exe` 父进程）替代原失效且易卡死的 `nsExec` + 32 位 `powershell.exe` / `Get-CimInstance` 进程清扫（彻底修复 `$'` 非法转义导致的 46 栈泄漏、WMI/管道挂起及 `_?=$INSTDIR` 原地卸载自杀隐患），覆盖 `$INSTDIR`、`$LOCALAPPDATA\RocketX\resources` 与 `$LOCALAPPDATA\com.lusipad.rocketx\pi-runtime`。
- 优化 full 安装包后置资源激活（`NSIS_HOOK_POSTINSTALL`）：同卷优先 O(1) `Rename` 瞬间迁入，跨卷回退带 300 秒上限与 `< NUL` 重定向的 `xcopy`，并补充进度日志与失败清理。
- 修复桌面主进程退出事件循环滞留（`main.rs`）：在 Windows `RunEvent::Exit` 中投递 `PostQuitMessage(0)`，绕过 `tao 0.35.3` 收到 Restart Manager `WM_ENDSESSION` 后不退出 `GetMessageW` 的缺陷（`tao#1157`），消除安装/卸载阶段 `RmShutdown` 空等超时。

### 实时消息可靠性与漏收修复

- 加固 DDP WebSocket 客户端（`packages/rc-client/src/realtime.ts`）：首次建连与每次重连均先完成 `login` 再对外置 `connected` 并下发全部订阅；严格区分明确认证失效（401/403/`error-invalid-token` 等才停止重连并上报 `onAuthFailure`）与瞬时断开/超时/5xx（改走退避重连，防止休眠唤醒或切网被误踢停连）；完善 `close()` 全量清理旧 token、订阅与定时器，并新增建连握手超时、主动 DDP `ping` 保活、半开 TCP 立即摘除重连、`probeLiveness()` 网络/前台唤醒探活与核心流 `nosub` 自动恢复。
- 修复会话初始化与断线补拉（`apps/web/src/stores/chat.ts`、`apps/web/src/lib/roomStreams.ts`）：在 `init()` 中先重置活动房间流缓存并提前注册全部流处理器与核心订阅，再异步建连，解决离线/弱网启动超时后永久丢失实时订阅的问题；断线重连、离线恢复及窗口/网络唤醒时去重执行补拉，并失效其他非活动房间的 `historyLoaded`，配合 `rooms-changed` / `notification` 消息兜底投影与 `openRoom()` 未读/新活动强制刷新，消除切回会话后消息空洞。

## v0.58.0 - 2026-12-06

### 多引擎主动环顾（Look-Around）与高信号自动否决闭环

- 新增默认开启的工作日定时只读环顾（`botLookAround.ts`、`botLookAroundRuntime.ts`，默认每 `4h` 且 `22:00–08:00` 静默）与 Rust `60s` 后台心跳事件（`bot_daemon.rs` 发射 `butler-bot-lookaround-tick`，含 `15s` 启动宽限、抗时钟回拨与主窗口最小化托盘保活）；将 `BotWakeupBridge` 提升至全局挂载（单主控去重、备机接力与 `AbortController` 卸载取消），并内置 3 次失败自动暂停熔断、静默标记 `BOT_QUIET_MARKER` 与已否决/已启动建议防复活（新失败 SHA 仍正常浮出）。
- 零成本预扫本机与远端雷达信号，对 GitHub `ci_failed` / `changes_requested` 自动执行只读预调查（单轮最多 3 项）并入队默认 `15` 分钟（`900s`）可否决倒计时；强制使用独立隔离 `AppServerController` 与 `allowedDynamicTools` 只读白名单，严格校验非 UNC 本机仓库路径与仓库名匹配，加固 `containsAnySecret`（拦截控制字符、零宽字符、全角字符、换行拆分与迭代 JSON 转义）及 `prChecksFixPrompt.ts` XML 围栏防逃逸；同步新增 `bot_suggest_next_step` 宿主工具、去重角标与双语文案。

### Poteto（土豆姐）交互重构与反向信任工程（Phases 1–4）

- **简报（Ketchup）默认首屏与三主面减法**：AI 管家默认首屏切至 `简报 / Ketchup`（`KetchupHomeSurface`），以单一去重 `DecisionItem[]` 汇聚待拍板权限、否决倒计时、远端洞察与离开摘要，支持 `1s` 实时倒计时、`J/K/Enter/V/D/Escape` 键盘极速分拣（输入框/IME/弹窗打开时自动禁用）、不可逆操作四路二次确认、内联非阻塞「否决即教学」标签（同因满 2 次自动聚类 `/correct` 固化提案）、4 段退出谓词进度条、24 小时交付成果与底部 `Goal Bar`（`自主推进 / 先采访 / 逐步确认`）；侧栏精简为严格 3 主面（`简报 / 同事 / 护栏`），6 项传统视图收纳进 `<details>`，并移除对话页 3 处重复提示条（替换为 `KetchupConversationBanner`，无待办零 DOM，`ButlerConversation.tsx` 降至 `1737` 行）。
- **5 类原生结构化消息卡、Rust 凭据库与手机端 IM 遥控**：新增 `<bot_home>/.secrets/<connector>.json` 写只读掩码凭据库（`0o700`/`0o600`、`zeroize`、`sha2` 前缀、屏蔽 Windows 保留设备名与符号链接，自动排除导出）；解析并内联渲染 5 类结构化消息卡（采访 / 复述确认 / `secret-request` / 内联否决 / 交付卡，`BotStructuredMessageCards` 提交后立即擦除明文密码且未水合否决卡默认 fail-closed）；打通 Rocket.Chat 授权手机端短口令（`/ketchup`、`ok`/`approve`、`veto [id] [reason]`、`babysit [repo] pr <n>`，fail-closed 操作者鉴权、防止 `ok thanks` / `ok veto` 误触发、硬拦截不可逆操作远程盲放行）与频道即岗位快捷绑定。
- **只追加审计轨迹、诚实异构模型抽查与 `/reflect` 进化提案**：新增 `<bot_home>/decisions.tsv` 只追加 6 列审计日志（`4 MiB` 上限、`0o600`、剥离 Unicode `Cf` 零宽/双向字符后防公式注入、拒收混淆/拆分密钥、读取时脱敏被篡改单元格、导出自动排除）；上线 5 层反向信任金字塔、`Rule ↔ Enforcer` 实时扫描表、诚实异构模型 `Attention` 抽查（未知厂商或默认同源引擎绝不伪标 `Cross-model`，无可用异构模型时诚实降级 `static-checker`）与 `/reflect` Diff 提案卡（写回 `MEMORY.md` / `SOUL.md` 并保留 `.history/undo.jsonl` 撤销链）。
- **本地受鉴权 Webhook 服务与 `make-bot-ui` 控制页生成器**：新增零额外 crate 的 Rust HTTP Webhook 服务（`bot_webhook.rs`，默认关闭且默认仅监听 `127.0.0.1`，支持 `0.0.0.0` 显式局域网/Tailscale 开关、`rkx_wh_<64hex>` 一次性密钥与 16B 加盐 SHA-256 恒定时间比对、`8 KiB` 请求头 / `64 KiB` 请求体 / `5s` 超时 / 16 并发 / 滑动窗口限流 `30/60s` 单钩子 & `60/60s` 单 IP、严格请求头白名单与 `<webhook_event>` 隔离入队）；配套 `HarnessWebhookSection` 与 `make-bot-ui` 一键脚手架生成器（零前端密钥 `index.html`、零依赖 Node 代理 `server.mjs` 含 `8s` 超时与 `0o600` 失败事件日志、`.env.example`）。

## v0.57.0 - 2026-12-04

### 统一 Bot MCP / CLI 工具桥与引擎无关 Bot 运行时

- 新增 Rust 原生 `rocketx_bot` Stdio MCP Server（`--bot-mcp`，JSON-RPC 2.0 有界 `512 KiB` 帧读取）与等价单次命令行模式（`--bot-cli`），直接复用 `bot_registry` 与 SQLite WAL `dispatch_mailbox` 暴露 8 项编排工具（`rocketx_bot_list`、`rocketx_bot_home_read`、`rocketx_bot_memory_append`、`rocketx_bot_mailbox_list`、`rocketx_bot_mailbox_send`、`rocketx_bot_delegate_worker`、`rocketx_bot_handover_workspace`、`rocketx_bot_propose_create`）及 `butler_bot_bridge_config` 命令；在 `<scope_dir>/.scope.json` 持久化规范 `accountScope`，保证登录态 Bot Home 端到端正确还原归属账号，并自动更新 `AGENTS.md` 引导。
- 向全部 ACP 进程（自动为 Claude Code 注入 `0o600` 临时 `--mcp-config` 并在退出/`SIGINT`/`SIGTERM` 清理；为 Codex CLI 以 TOML v1.0 字面量格式注入 `mcp_servers.rocketx_bot` 并加固 Windows `.cmd` 引号防注入）、直接 PTY、脱离 Sidecar PTY（强制环境变量白名单防伪造）及 Pi / Codex `AppServerController` 自动挂载 `rocketx_bot` 工具桥，让任意引擎无需依赖宿主动态工具即可原生担任 Bot。
- 落地跨进程桥接动作执行器（含跨账号围栏、跳数上限、脱敏回执消重与毒消息重试上限）与引擎无关 `startBotSession` 启动器；Bot Studio「资料与引擎」页新增「引擎桥接（MCP / CLI）」卡片，支持一键复制外部 MCP 客户端配置 JSON 与一键启动 ACP / Butler Bot 会话。

### 后台唤醒守护、否决窗口队列、动态信任阶梯与窄 PR 流水线

- 新增 Rust 后台常驻唤醒守护线程（`bot_daemon.rs`，每 `3s` 可中断轮询、`Condvar` 即时响应退出）与持久化 SQLite WAL 否决队列（`bot_veto_queue.sqlite`），主窗口最小化托盘或重载期间仍持续推进倒计时并只读探测邮箱，经 `butler-bot-wakeup-pending` 与 `butler-bot-veto-ready` 实时推送唤醒前端；提供 7 个 `spawn_blocking` 异步命令，全量状态跃迁采用 `BEGIN IMMEDIATE` 原子 CAS、跨平台符号链接防护及含 JSON Unicode 转义（如 `\u0073k-`）的迭代秘钥拒收。
- 上线四档动态信任阶梯（`readonly → confirm → optimistic_veto → autonomous`）与「犯错两次升级硬规则」聚类器（`botTrustLadder.ts`）：按交付通过率 / 否决率 / 回滚率自动给出升降级建议，自动扫描 `MEMORY.md` 重复教训并一键派发 Worker 固化为回归测试、Lint 规则或架构棘轮。
- 新增 `pstack` 风格四阶段窄 PR 流水线（`narrowPrPipeline.ts`：失败测试先行 → 默认 `≤8` 文件 / `≤400` 行最小改动 → 优先异构模型对抗审阅 → 证据门禁与否决窗口），并打通 Rocket.Chat 频道/群聊/私聊 `@Bot` 远程直连路由（`botRoomRouter.ts`，自动剥离代码块与 `>` 引用防误唤醒，500 条 FIFO `messageId` 去重，保留 `@butler --help` 参数连字符）。
- Bot Studio 新增第 4 页签「信任与否决」（`BotTrustVetoPanel`），并在「Needs You」抽屉挂载待否决倒计时停靠区（`BotVetoDockSection`，队列为空时零 DOM 渲染），提供 1 秒按需倒计时、「一键否决」与「立即放行」；同步新增 `bot_schedule_veto_action`、`bot_narrow_pr_plan`、`bot_escalate_recurrent_rule` 宿主工具与完整 `zh-CN` / `en-US` 双语覆盖，并修复 `token-usage-panel.spec.ts` 午夜 `00:00–01:00` 时间边界越界问题。

## v0.56.0 - 2026-12-03

### 跨来源工作台重构、事实证据校准与日常协作全链路闭环

- **先校正事实与账号隔离底座**：建立账号作用域与请求代际双重守卫（`createWorkAccountGuard`），彻底拦截切号途中滞后响应的跨账号串卡、落草稿或派工；修复空闲执行器结合未变化 Git 快照伪造完成证据的缺陷，保证仅在工作区真实变化时更新核验指纹且本地代码检查不越权点亮外部验收条件；在共享工作卡预调查召回前自动裁剪个人长期记忆，实现私密记忆零泄露。
- **打通多来源事实证据核验与工作台双视图防火墙**：新增 Rust 原生 GitHub PR Check Runs 核验通道（`butler_github_get_pr_checks`）与带当前版本的客户端复测记录器（`workRetestEvidence`），自动拦截跨仓库同号、旧构建版本及存在矛盾结果的虚假完成信号；拆分为「我的工作 / 待分拣」双视图（`WorkTriageView`），后台只读预调查交付 AI 方案草稿（`WorkPreparedDraftBanner`），外部合并或完结仅推进至「结果待看」，坚持由本人最终确认完成；支持待分拣顶部透明展示已静默来源并一键「撤回」。
- **日常连续协作、原位拍板与可试用工作方法**：上线跨群话题、管家私聊、工作卡详情三端互通的单次消费拍板与「先别发给客户」冻结/恢复回群机制（`workDelegationContinuity` + `MessageFollowupInlineBar` + `WorkPortalContinuitySection`）；管家私聊新增零等待「我离开后，有什么需要我？」摘要卡（`ButlerAwayDigestCard`）；支持看板多选卡片生成可移除引用芯片一键带入管家对话（`WorkCardDelegateBar`），并在卡片结项时提供一键「存为下次可试用做法」与人工试用后再授权例行的渐进式托管闭环（`workMethods`）。

## v0.55.0 - 2026-12-02

### 工作面板主动拉取分析 ADO / GitHub 动态与一键纳管闭环

- 新增 Rust 原生 GitHub 工作区雷达（`butler_github_work_radar`）：自动扫描本机工作区 Git `origin` 与卡片显式关联仓库（支持复用系统凭据库 PAT 或本机已登录的 `gh auth token`），非阻塞批量拉取 PR、Issue、评审状态（`approved` / `changes_requested` / `review_required`）及 Check Runs 结论摘要。
- 打通一级「工作」面板后台 ADO + GitHub 双源节流同步与状态对账（`workRemoteRadar` + `workPanelTracker`）：零 Token 实时识别远端 **CI 构建失败、PR 评审打回、待我评审 PR、ADO 工作项逾期及已合并/完结事项**，自动将阻塞信号注入已关联卡片行内摘要并浮出至「需要你」，将已完结远端单据平滑推进至「结果待看」提示收尾（严格保护用户手动锁定的状态不被覆盖）。
- 上线「ADO / GitHub」远端动态抽屉（`WorkRemoteRadarDrawer`）与按需管家深度诊断：右上角提供带待处理角标的快捷入口与多维筛选，未纳管 PR/Issue/工作项支持一键纳入工作列表并自动绑定本机仓库；点击巡检条或抽屉中的「AI 诊断修复 / AI 预审 Diff / AI 分析」即可拉取真实 PR Diff、失败日志或单据评论，经 `<untrusted_ci_logs>` / `<untrusted_remote_context>` 防注入隔离后交由管家输出精炼结论与下一步动作。

## v0.54.1 - 2026-12-02

本版与 `v0.54.0` 功能内容相同，是该版本可发布的修补：`v0.54.0` 在 `CI` 全量 UI 冒烟中被 `tests/ui/work-first-navigation.spec.ts` 的旧版默认导航项列表断言（未同步新增的一级入口「Token 用量」）拦下，而 `v*` 标签受仓库不可变规则保护、不可移动或删除，因此按「版本即标签」约定同步测试断言后以 `v0.54.1` 出号；`v0.54.0` 草稿 Release 已删除，未公开发布。

### 全源 Token 消耗统计面板（Token Usage Analytics）

- 上线独立「Token 用量」统计面板（`ButlerTokenUsagePanel`）：支持从 AI 管家侧栏一级导航或配额快显胶囊一键直达，并同步内嵌展示在「设置 → AI」页面，可一键跳回完整大盘。
- 落地 Rust 原生全源会话账本扫描聚合引擎（`token_usage.rs`）：异步非阻塞聚合内建 Pi 全协作场景（管家与工作卡对话、AI 讨论组/圆桌、群消息自动跟进、定时例程与巡检）以及本机 Codex CLI / ACP（含多账号 `CODEX_HOME` 累计快照增量去重）与 Claude Code / ACP（按流式 `message.id` 去重防重算）的真实 Token 消耗。
- 提供「今日 / 近 7 天 / 近 30 天 / 累计」与「全部引擎 / Pi 管家 / Codex / Claude Code」即时交叉筛选，展示总消耗 Token、净输入/生成输出比例、Prompt 缓存命中省流率、主力模型、每日堆叠消耗趋势图及场景/模型/高消耗会话 Top 排行。

### AI 讨论组圆桌常驻复用与冷启动握手修复

- 修复新安装或 Windows Defender 实时扫描下首次触发 AI 讨论组时报 `Codex app-server 请求超时：initialize` 的问题：`pi_app_server.mjs` 启动时仅加载零依赖输出护栏并即时注册 `readline`，`initialize` 与静态目录请求不再受重型 SDK 冷加载阻塞（握手耗时降至百毫秒内），核心模块改为按需两阶段异步预热。
- 将客户端冷启动握手与首次目录加载超时预算提升至 `60s`，并在 `TauriPiTransport` 中补齐子进程 `processId` 落位前的早期输出与退出事件缓冲，消除进程快速事件竞态。
- 为后台自动化与 AI 讨论组（`codexAutomation`）引入按 `threadId` 多路复用的共享常驻 `AppServerController`，使圆桌多席位接力（产品 → 架构 → 挑刺官 → 主理人）与连续追问直接复用同一预热进程而不再每席位反复启停 `node.exe`，并补齐首次直接进入讨论组时的默认工作区自动初始化兜底。

## v0.54.0 - 2026-12-02

### 全源 Token 消耗统计面板（Token Usage Analytics）

- 上线独立「Token 用量」统计面板（`ButlerTokenUsagePanel`）：支持从 AI 管家侧栏一级导航或配额快显胶囊一键直达，并同步内嵌展示在「设置 → AI」页面，可一键跳回完整大盘。
- 落地 Rust 原生全源会话账本扫描聚合引擎（`token_usage.rs`）：异步非阻塞聚合内建 Pi 全协作场景（管家与工作卡对话、AI 讨论组/圆桌、群消息自动跟进、定时例程与巡检）以及本机 Codex CLI / ACP（含多账号 `CODEX_HOME` 累计快照增量去重）与 Claude Code / ACP（按流式 `message.id` 去重防重算）的真实 Token 消耗。
- 提供「今日 / 近 7 天 / 近 30 天 / 累计」与「全部引擎 / Pi 管家 / Codex / Claude Code」即时交叉筛选，展示总消耗 Token、净输入/生成输出比例、Prompt 缓存命中省流率、主力模型、每日堆叠消耗趋势图及场景/模型/高消耗会话 Top 排行。

### AI 讨论组圆桌常驻复用与冷启动握手修复

- 修复新安装或 Windows Defender 实时扫描下首次触发 AI 讨论组时报 `Codex app-server 请求超时：initialize` 的问题：`pi_app_server.mjs` 启动时仅加载零依赖输出护栏并即时注册 `readline`，`initialize` 与静态目录请求不再受重型 SDK 冷加载阻塞（握手耗时降至百毫秒内），核心模块改为按需两阶段异步预热。
- 将客户端冷启动握手与首次目录加载超时预算提升至 `60s`，并在 `TauriPiTransport` 中补齐子进程 `processId` 落位前的早期输出与退出事件缓冲，消除进程快速事件竞态。
- 为后台自动化与 AI 讨论组（`codexAutomation`）引入按 `threadId` 多路复用的共享常驻 `AppServerController`，使圆桌多席位接力（产品 → 架构 → 挑刺官 → 主理人）与连续追问直接复用同一预热进程而不再每席位反复启停 `node.exe`，并补齐首次直接进入讨论组时的默认工作区自动初始化兜底。

## v0.53.0 - 2026-12-02

### 一级「工作」面板、行内状态直控与 AI 主动巡检

- 在左侧主导航新增独立一级「工作」入口（与消息、管家、待办并列，带实时待处理/进行中角标一键直达），待办「推进」动作同步支持直跳定位目标工作项。
- 重构工作面板默认视图为紧凑分组列表（`需要你 → 结果待看 → 正在推进 → 待开始 → 已停止`），支持一键无缝切换四列看板视图，统一列表各行垂直列轴线对齐、1280px 笔记本主从分栏比例与详情简报布局。
- 新增 `distillWorkCardDigest` 精炼摘要引擎：自动剥离原始 Markdown 标题、代码块、XML 协议标签与开场寒暄，提炼 1–2 句可读进展说明，并支持行内一键自定义覆写。
- 新增行内状态与优先级直控胶囊菜单（`WorkStatusMenu`）及看板列拖拽流转：支持一键勾选完成（含受跟进/受阻卡片自动补齐人工确认证据平滑过门禁）；后台周期同步运行中本机会话与工作区 Git 分支/脏文件计数，同时对用户手动修改过的状态加锁保护、绝不越权覆盖。
- 上线顶部轻量脉搏与 AI 主动盲区巡检栏（`WorkInspectionStrip`）：自动过滤下方列表已呈现事项避免重复抢占注意力，仅提示长时间无推进的停滞任务、未纳管仓库脏改动与逾期待办，并提供一键动作与管家综合巡检入口。

### 多 Bot 工坊、独立人格记忆与编排唤醒

- 落地 Rust 原生多 Bot 注册表（`bot_registry.rs`）：每个分身拥有独立 `bots/<slug>/` 目录（`bot.json`、`SOUL.md`、`MEMORY.md`、`AGENTS.md`、`memory/`、`skills/` 与最多 20 版可撤销历史），自动迁移旧版全局明文记忆镜像，并支持带敏感凭据与本机路径脱敏校验的 Bot 包导入/导出。
- 上线「助手分身」侧栏切换条（`BotRosterStrip`）与「Bot 工坊」抽屉（`BotStudioDrawer`）：支持创建、克隆、暂停/恢复、房间绑定、执行引擎（Pi Butler / ACP Agent）与模型覆盖配置，以及可视化编辑人设、长期记忆和专属技能。
- 打通群聊 `@bot-slug` 精准路由唤醒、跨分身编排委托（`list_bots` / `delegate_to_bot` / `check_bot_delegations` / `send_bot_message` 宿主工具与 `BotWakeupBridge` 后台唤醒）及按分身隔离的 Pi Runtime 上下文注入。

### 消息跟进闭环（Message Follow-up）

- 为聊天消息新增「让管家跟进」闭环（`messageFollowup`）：基于话题上下文与本地只读工作账本证据进行内容指纹去重评估，自动在原话题下发布带机器人标识的阶段进展回复，遇到需本人拍板的问题通过非侵入通知一键直跳原话题，并在目标达成或原消息失效时自动收尾。

## v0.52.0 - 2026-11-30

### 终端与脱离宿主守护进程（Detached PTY Sidecar）

- 用 Rust `portable-pty` + Tauri 事件流 + `xterm.js` 升级工作区终端抽屉，替代管道轮询，支持交互式 CLI / TUI、完整 ANSI 渲染与尺寸自适应，并打通应用内「对话 ↔ 真终端」双向接力与外部 CLI/IDE 写者单写者互斥校验。
- 新增独立脱离运行的 PTY Sidecar 守护进程（`--rocketx-pty-daemon`）与休眠/断开 CLI 会话恢复栏：守护进程在线时终端自动托管并增量同步 UTF-8 输出，应用关闭前触发防死锁生存确认并自动分离（detach）存活会话，重开后可无损重连并回放滚动缓冲。
- 落地柔性二叉树多标签分屏工作台（`ButlerSplitStage`），支持在 Butler 与 ACP 工作区中将对话、Diff 与真终端横向/纵向零卸载停靠，并同步升级工作台材质与触感。

### Hook 状态总线、全局「Needs You」、多账号热切与 Diff 闭环

- 新增带随机鉴权令牌的 Rust 回环 HTTP Hook Server、OSC 7501 终端状态兜底与跨平台托管 Hook 安装器（含工作区启动预信任）；`acp_bridge.mjs` 从回合级细化为工具调用级权限握持。
- 上线全局「Needs You」注意力抽屉与侧边栏折叠状态胶囊，引入窗口聚焦 + 键鼠在场门控防误消机制及手动标未读保护。
- 新增多账号免登出秒切与实时配额监控：支持 Claude 指针包装器（已打开终端免重启切换账号）与 Codex 隔离 `CODEX_HOME`（含符号链接防泄密护栏），并在侧边栏提供额度快显胶囊与精准重置倒计时。
- 升级工作区 Diff 抽屉支持逐行/多行审阅批注并一键投递给活跃 Agent，集成有界 PR Check 失败日志拉取与一键交由 Agent 修复闭环。

### 多环境执行宿主、编排邮箱与混合明文记忆

- 扩展工作区模型一等支持非 Git 普通文件夹，新增 `.devcontainer` / `.cursor` 初始化脚本自动识别与 SHA-256 信任确认执行；强化 Git Worktree 全限定基线分支与安全清理门禁（校验未推送提交、活跃终端与已退役名称防历史串扰）。
- 新增 `ExecutionHost` 严格 fail-closed 路由模型与配置面板：支持本地、WSL（`wsl.exe -d <distro>` 原生 Git 与初始化直通）及 SSH 远端目标探测与管理。
- 落地 Rust SQLite WAL 持久化 `DispatchMailbox` 编排邮箱（支持宿主工具与抽屉收发回复）、编排深度/基线偏移/生命期权威防伪栅栏、`--once` 复合 PR Watchpoint、群聊圆桌串行轮次锁，以及按账号隔离且可人工直接修订/撤销的明文 `SOUL.md` / `MEMORY.md` 双向镜像记忆。

### 架构下三角解耦与静态防退化门禁

- 完成全仓库 MIT 公理设计（DSM）严格下三角分层解耦与 `check-architecture-boundaries.mjs` 零循环/零上三角门禁，并收紧四大核心工作台组件的拆分与单调行数上限棘轮（同步消除宽整仓订阅与渲染期序列化对比）。

## v0.51.1 - 2026-11-28

### 修复与架构解耦

- 启动阶段先注册日历、待办、工作台等核心模块并对 AI 运行时探测设置 `1.5s` 首屏放行上限，管家页展示非阻塞准备提示，后台阶段与全屏错误门禁同慢探测解耦（issue `#402`）。
- 新增桌面非凭据客户端配置备份与空 WebView 存储自动恢复（覆盖服务器地址、账号作用域、日历、待办、工作台与界面偏好，自动剥离 `rcx-auth` 与 PAT），并兼容导入旧版 `.dsh` / `.codex` 模型配置。
- 引入正交 `needsReauth` 会话门控：断网、无 token 恢复远端账号或收到 401/403 时不再覆盖 `rcx-owner` 为 `local-user@local`，完整保留原账号本地日历、工作台与管家数据库作用域。

## v0.51.0 - 2026-11-27

### 多角色 AI 圆桌与讨论组协作

- 支持直接在频道/群组内创建「AI 讨论组」或将 AI 讨论组一键拖入任意普通群聊（默认仅 `@提及` 响应，按住 `Shift` 拖放可自动注入《圆桌决议摘要》待审草稿）。
- 内置 4 席位多角色 AI 圆桌（`🧭 产品设计`、`🏗️ 架构工程`、`⚡ 挑刺官`、`🎯 主理人`）并支持自定义席位与独立驱动模型绑定：只读推演并输出交互式《方案决议卡》，用户打断即可中止旧接力并以最新前提重开。
- 点击「拍板并交付执行」触发两阶段真闭环（`架构工程 · 施工交付` 真实修改代码与测试 → `挑刺官 · 独立验收` 只读审计 `git diff` 与测试输出），通过后自动写入绑定全部验收标准的 `test_run` 证据跨越完工门禁，并由 4 层防 Worktree 爆炸护栏按脏区安全切换原位快照或隔离 Worktree；群内 `@` 菜单准确显示各圆桌角色席位以支持后续 `@` 追问。

### GitHub Issue 原生全闭环工作流

- 新增工作区 Git `origin` 仓库自动识别（`owner/repo`）、本机 `gh auth token` 凭据自动复用、完整 Issue 正文与评论拉取（`butler_github_get_issue_detail`）以及无 `gh` CLI 时的 GitHub REST API PR 创建回退。
- 在「AI 管家 → 连接器」Issue 列表与「新建 AI 讨论组」弹窗支持输入 `#N`、`owner/repo#N` 或 URL 一键导入 Issue 上下文并发起圆桌或看板派工。
- 关联了 GitHub Issue 的圆桌决议卡在验收完成后自动解锁「提交并创建 PR (`Closes #N`)」，自动脱离主干切出 `fix/issue-N` 分支、提交推送、创建 PR 并同步回写 Issue 评论；同时向 Agent 注册 `github_get_issue` 与受策略管控的 `github_create_comment` 宿主工具。

### AI 管家工程套件与全局双语体系

- 新增工作区 Diff 与 Git Checkpoint 快照抽屉（Unified / Split 视图、单文件 Stage / Unstage / Discard、快照回滚、分支切换、直接 Commit / Push / PR）、多标签工作区终端抽屉、MCP Hub 托管配置、Skills 工坊、`.rocketx/policy.json` 安全策略门禁与带 SSRF 防护的本地网页只读检查器。
- 支持一键粘贴 NewAPI / 中转站配置片段自动解析并与裸地址 `/v1` 自适应规范化、自动识别 Anthropic / OpenAI Responses / OpenAI Completions / Gemini 协议。
- 落地完整 `zh-CN` / `en-US` 全应用双语字典，支持随系统或 `C` locale 冷启动切换并在设置页与登录页免刷新即时切换。

## v0.50.3 - 2026-11-21

### 打包与跨平台兼容性

- 升级 `@tauri-apps/cli` 至 `2.12.6`，修复 Linux AppImage 包内 `AppRun.wrapped` 权限为 `0770` 导致在 `firejail --appimage` 或跨用户执行时失败的问题。
- 在桌面端 Linux 托盘初始化失败或桌面环境缺少系统托盘（如无托盘的 X11 / headless Xvfb）时降级继续启动主窗口，并本地化系统托盘菜单标签。
- 为无桌面会话的裸 X11 / headless `Xvfb` 环境增加 `xdg-desktop-portal` 启动阻塞防护，并在小分辨率 Linux 显示器（如 `800x600`）下自动约束主窗口初始尺寸与最小尺寸。
- 为冷启动管家、侧边导航、首次引导、登录页、工作区配置与设置页新增系统语言自适应（中文环境使用简体中文，非中文及 `C` locale 自动切换为英文），并在「设置 → 外观」提供界面语言手动切换。
- 在发布构建检查与 CI 中补充 AppImage SquashFS 权限校验，以及跨用户 root 解压离线无托盘 `Xvfb`（`LANG=C`）真实运行截图与 OCR 门禁。

## v0.50.0 - 2026-11-20

### 聊天

- 点击引用、搜索结果、本站消息链接或通知可定位到历史消息及话题回复。普通打开会话回到最新消息，阅读历史时保留滚动位置。
- 修复离开消息页后漏发通知、部分未打开会话收不到提醒，以及延迟的已读确认覆盖新消息的问题。
- 修复旧消息中的 HTML 和视频附件入口。HTML 静态报告可按声明的字符集解码，支持最大 12 MiB。带封面的 MP4 会打开视频原件，读取期间显示进度。

### AI 工作台

- 新工作可以绑定项目，通过工作台查看执行现场、待决定事项、工作记录和成果。在本地模式也可使用工作台和待办。
- 升级时按账号与服务器隔离待办数据。无法确认归属的旧待办库保留在本机。
- 桌面安装包提供 Pi 运行所需资源。使用自有模型时，需在模型设置中配置相应服务和凭据。
- 原来选择 Codex 或 DSH 的管家设置会转为 Pi，原先关闭 AI 的设置会保留。旧版 DSH 私聊绑定无法自动续接，请在升级前保存仍需使用的对话内容。

## v0.44.18 - 2026-10-27

### 修复

- 修复已有房间（讨论、私聊群组、公开频道）重命名时无法使用中文与 Unicode 名称的问题（issue #397）：
  - 修复群信息面板中编辑房间名称时的输入法组合状态（IME composition）处理，避免拼音选词时的回车或 Escape 触发提前提交或关闭面板，并增加防重复提交保护。
  - 房间设置保存接口对齐 Unicode 命名语义，在改名成功后主动回读房间与订阅信息，保证侧边栏会话列表与群信息面板即时展示最新中文名称。
  - 当服务端开启严格命名限制时，保持原有名称并展示明确的管理员命名设置提示，避免产生假成功状态。

## v0.44.17 - 2026-10-23

### 修复

- 修复讨论名称无法使用中文、空格与常用标点的问题（issue #397）：
  - `v0.44.15` 将讨论名称误套用了频道/群组的严格 ASCII 字符集校验（`[0-9a-zA-Z-_.]`），导致包含中文的讨论创建被客户端拦截。
  - Rocket.Chat 服务端讨论本质上通过随机 ID 标识，`t_name` 存入展示名称且服务端本身支持 Unicode。现将讨论名称校验与清洗从 `slugifyRoomName` 分离为专属的 `normalizeDiscussionName`，放行中文、常用标点及连续空白合并，在所有讨论创建入口（「+」菜单、会话分类、工作项关联讨论等）全面支持中文名称。
- 修复桌面端与 Web 端部分 HTML 静态文件及经 CDN/对象存储重定向的文件下载失败或超时问题（issue #398）：
  - 修复 Tauri 桌面端在调用 `plugin-http` 时，因浏览器 `Headers` 对象静默过滤被列入 Forbidden Headers 的 `Accept-Encoding` 请求头，导致服务端强制以 Gzip/Deflate/Brotli 压缩传输但客户端原生插件缺少解压能力而报错的问题；为 `tauri-plugin-http` 补齐压缩解码特性支持，并保留 Plain Headers 传递。
  - 修复服务端或安全网关返回非 `identity` 压缩编码时，客户端误用原始 `Content-Length` 对比解压后字节数导致判定文件不完整并陷入死循环重试超限的问题。
  - 修复文件下载重定向至 S3/MinIO/OSS 等第三方对象存储或 CDN 域名时，Tauri 原生 HTTP 客户端因未注册动态域权限拦截请求的问题，重定向时自动扩展临时 Origin 白名单。
  - Web 端下载链接补齐 `?download` 参数，引导浏览器触发保存文件而非直接在页面内被策略拦截。

## v0.44.16 - 2026-09-26

### 修复

- 修复导致局域网 P2P 直传在两台真实 Windows 设备之间连不通的两处根因（issue #369）。此前十轮修复都集中在发包链路与服务器指纹，这一轮完整分析后确认握手与传输协议本身无误，卡住的是单机测试看不到的两层：
  - **Windows 防火墙放行从未生效**：`v0.44.8` 起启动时静默执行的 `netsh add rule` 在普通权限下必然失败（「请求的操作需要提升」），而 Windows「允许访问」弹窗被取消、或由非管理员点击时生成的阻止规则优先于任何放行规则。现在点击 P2P 直传时才检查本机防火墙，确定被挡时请求一次管理员授权并放行（域/专用网络不限来源，公用网络仅限本地子网），拿不准时先直传、失败后再请求授权并自动重试一次。
  - **服务器身份在限流时静默降级**：`settings.public` 返回 429 时被当成「服务器没有这个设置」，退避重试从未执行，LAN 指纹当次退回接入地址算法；一端读到 `uniqueID`、另一端被限流时两端永远发现不了对方。现在限流算作读取失败并真正退避重试，同一设置的并发读取合并为一次请求，老版本服务端的全量设置只拉一次。
- 修复局域网发现线程收包出错时静默退出、本机从此既不广播也不接收的问题；现在记录错误后继续运行。
- 修复大文件直传在接收方做完整文件校验期间，发送方因固定 30 秒超时误报失败的问题；等待时限按文件大小放宽。
- 修复下载被代理、安全网关或杀毒软件中途掐断时直接报 `error decoding response body` 的问题：中断后按 HTTP Range 自动续传（服务器不支持 Range 时重新下载并跳过已收到的部分），最多重试 3 次，失败时给出可理解的原因（issue #393）。

### 说明

- 防火墙检查默认不运行、不需要管理员权限：启动时和设置页都不碰防火墙，只有点击 P2P 直传按钮时才检查。检查只看局域网实际使用的网卡所属的网络类型（VPN/TUN、Hyper-V 虚拟网卡不参与），并识别「阻止所有传入连接」、组策略接管、其他端口规则拦截以及第三方安全软件接管等本机无法一键放行的情况，给出对应的处理方式。
- 两台设备都需要放行：点击的一方只能修复本机，如果发现了对方却连不上，请让对方在与你的私聊里也点一次 P2P 直传完成授权。

## v0.44.15 - 2026-09-13

本版与 `v0.44.14` 内容相同，是该版本可发布的修补：`v0.44.14` 的标签在三平台构建的
`cargo fmt --check` 环节被拦下（新增的 LAN 指纹来源用例有一处换行不符合 rustfmt），
而 `v*` 标签受仓库规则保护、不可移动或删除，因此按「版本即标签」的约定重新出号。
`v0.44.14` 的草稿 Release 已删除，未公开发布。

### 修复

- 修复局域网互相发现失败的真正根因：`settings.public` 的 `_id` 过滤在 Rocket.Chat 6.x 上被忽略，`uniqueID` 与 `Site_Url` 都读不到正确的值（旧实现取 `settings[0].value`，拿到的是无关键的值）。这是 `v0.44.13` 改用服务器身份指纹后仍然发现不了对方的原因，也一并修好了引用回复的链接前缀（issue #369）。
- 修复创建讨论组、群组、团队时房间名不合法被服务端拒的问题：中文、空格、标点此前被原样发出，服务端默认只放行 `[0-9a-zA-Z-_.]`。清洗集中到客户端边界，四个创建入口一次覆盖（issue #392）。
- 修复讨论与私聊的「加人」权限边界：讨论只有创建者能加人，非创建者此前会看到一个必然失败的入口。

### 新增

- 新增团队管理面板：管理成员（加 / 移出）、管理房间（新建 / 挂载 / 移出 / 设为主频道），以及改名、解散、退出。此前只能创建团队，建完就管不了。
- 新增「把服务器上的用户全部加进来」（`channels.addAll` / `groups.addAll`），默认只加在线用户，取消勾选才加全量。
- 新增「把频道转换为团队」（`convertToTeam`）。
- 新增房间级创建讨论：Rocket.Chat 的讨论不要求来源消息，所以群里一条消息都没有时也能开讨论。入口在「+」菜单、会话分类与群信息三处。
- 新增「复制聊天记录到另一个会话」：私聊加人只能新建空会话、历史留在原处，现在可以把最近 30 / 100 / 全部消息转发到新会话（每条带引用块、显示原作者，原会话记录不删）。
- 草稿改为跨设备同步：本地立即生效并防抖写入服务端，登录或刷新时拉回其他设备写的草稿。
- 个人资料补上昵称与个人简介（此前只能改姓名）。
- 个人卡片新增「停用 / 启用账号」（管理员）。停用后无法登录，历史消息与成员关系保留。

### 说明

- 团队频道只能「先建房间再挂到团队」：`groups.create` / `channels.create` 的 schema 里虽有 `teamId`，服务端 handler 并不读取它。
- 自定义状态只做服务端状态清单的增删。**把自定义状态挂到自己身上是 Rocket.Chat 实时协议侧的能力，REST 接口做不到**（`users.setStatus` 只接受在线状态，`updateOwnBasicInfo` 的 `statusType` 不生效），因此没有提供该入口。
- 管理设备（登录设备列表 / 远程登出）未提供：该功能属于 Rocket.Chat 企业版且完全基于实时协议，没有 REST 接口。
- 讨论里不能再建讨论：Rocket.Chat 明确拒绝嵌套讨论（`error-nested-discussion`）。
- 局域网指纹仍只有一个权威值，**两台设备需要都升级到 `v0.44.15` 及以上才能互相发现**（与 `v0.44.13` 算法一致）；读不到服务器身份时自动退回接入地址归一化。

## v0.44.14 - 2026-09-13

### 修复

- 修复局域网互相发现失败的真正根因：`settings.public` 的 `_id` 过滤在 Rocket.Chat 6.x 上被忽略，`uniqueID` 与 `Site_Url` 都读不到正确的值（旧实现取 `settings[0].value`，拿到的是无关键的值）。这是 `v0.44.13` 改用服务器身份指纹后仍然发现不了对方的原因，也一并修好了引用回复的链接前缀（issue #369）。
- 修复创建讨论组、群组、团队时房间名不合法被服务端拒的问题：中文、空格、标点此前被原样发出，服务端默认只放行 `[0-9a-zA-Z-_.]`。清洗集中到客户端边界，四个创建入口一次覆盖（issue #392）。
- 修复讨论与私聊的「加人」权限边界：讨论只有创建者能加人，非创建者此前会看到一个必然失败的入口。

### 新增

- 新增团队管理面板：管理成员（加 / 移出）、管理房间（新建 / 挂载 / 移出 / 设为主频道），以及改名、解散、退出。此前只能创建团队，建完就管不了。
- 新增「把服务器上的用户全部加进来」（`channels.addAll` / `groups.addAll`），默认只加在线用户，取消勾选才加全量。
- 新增「把频道转换为团队」（`convertToTeam`）。
- 新增房间级创建讨论：Rocket.Chat 的讨论不要求来源消息，所以群里一条消息都没有时也能开讨论。入口在「+」菜单、会话分类与群信息三处。
- 新增「复制聊天记录到另一个会话」：私聊加人只能新建空会话、历史留在原处，现在可以把最近 30 / 100 / 全部消息转发到新会话（每条带引用块、显示原作者，原会话记录不删）。
- 草稿改为跨设备同步：本地立即生效并防抖写入服务端，登录或刷新时拉回其他设备写的草稿。
- 个人资料补上昵称与个人简介（此前只能改姓名）。
- 个人卡片新增「停用 / 启用账号」（管理员）。停用后无法登录，历史消息与成员关系保留。

### 说明

- 团队频道只能「先建房间再挂到团队」：`groups.create` / `channels.create` 的 schema 里虽有 `teamId`，服务端 handler 并不读取它。
- 自定义状态只做服务端状态清单的增删。**把自定义状态挂到自己身上是 Rocket.Chat 实时协议侧的能力，REST 接口做不到**（`users.setStatus` 只接受在线状态，`updateOwnBasicInfo` 的 `statusType` 不生效），因此没有提供该入口。
- 管理设备（登录设备列表 / 远程登出）未提供：该功能属于 Rocket.Chat 企业版且完全基于实时协议，没有 REST 接口。
- 讨论里不能再建讨论：Rocket.Chat 明确拒绝嵌套讨论（`error-nested-discussion`）。
- 局域网指纹仍只有一个权威值，**两台设备需要都升级到 `v0.44.14` 及以上才能互相发现**（与 `v0.44.13` 算法一致）；读不到服务器身份时自动退回接入地址归一化。

## v0.44.13 - 2026-09-09

### 修复

- 修复灯箱只能点右上角关闭的问题：图片周围的空白区域点击即关，拖拽平移松手不再误关（issue #388）。
- 修复局域网两台设备用不同入口地址（IP 与主机名、HTTP 与 HTTPS）登录同一台 Rocket.Chat 时互相发现不了、提示「对方当前不可用 P2P 直传」的问题。服务器身份改由服务器自报的 `uniqueID` 决定，不再由客户端的接入地址决定（issue #369）。
- 修复图片加载失败时不产生任何可区分证据的问题：401/403、网络中断、零字节响应、解码失败与渲染失败现在各自写入桌面端可导出的诊断日志，界面文案不变（issue #382）。

### 新增

- 局域网公告被过滤时记录拒绝分类（协议版本 / 畸形包 / 自我回声 / 服务器身份不匹配）与累计计数。此前这道闸的全部分支都是静默返回，「被服务器身份过滤掉」与「根本没收到包」在诊断日志里无法区分。

### 说明

- 局域网服务器身份指纹的算法在本版变更。**两台设备需要都升级到 `v0.44.13` 及以上才能互相发现**；与旧版本混用时，新版会在诊断日志中记录 `reason=server_fingerprint`。
- 读不到 `uniqueID` 的服务器（旧版本 Rocket.Chat、设置接口不可达）自动退回原来的接入地址归一化算法，行为与升级前一致。
- 设备身份钥匙串的作用域未改动，现有设备身份与信任固定不受影响。

## v0.44.12 - 2026-09-09

### 新增

- 新增 `pnpm sync-version <x.y.z>`，一步对齐全部版本面（8 个 `package.json`、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、`CHANGELOG.md` 与两处发布文档），复用发布校验器的同一份清单，并在目标 CHANGELOG 条目缺失时拒绝写入任何文件。
- 新增 `pnpm precheck:release`，在本地先校验发布合同与三处文档版本，再依次运行类型检查、架构边界检查、纯函数测试与全量回归，把发布门禁失败从 CI 提前到本地。

### 修复

- 修复多层回复引用卡片显示内部引用链接的问题（issue #387）。
- 修复通知事件与原生补拉交错时重复定位旧消息的问题（issue #381）。
- 修复 LAN 组播或 mDNS 不可用时连带阻断广播发现的问题（issue #369）。
- 修复透明 PNG 灯箱被错误垫白的问题（issue #386）。

### 说明

- `v0.44.11` 候选未发布：其发布文档版本面未与 `package.json` 同步，桌面门禁在打包前拦下。本版承接该候选的全部修复。

### 验证

- 全量回归 1090 项、类型检查、架构边界检查、发布合同校验、`pnpm precheck:release` 通过。

## v0.44.11 - 2026-09-08

### 修复

- 修复多层回复引用卡片显示内部引用链接的问题（issue #387）。
- 修复通知事件与原生补拉交错时重复定位旧消息的问题（issue #381）。
- 修复 LAN 组播或 mDNS 不可用时连带阻断广播发现的问题（issue #369）。
- 修复透明 PNG 灯箱被错误垫白的问题（issue #386）。

### 验证

- 全量回归 1087 项、相关 UI 回归 7 项、Web 生产构建、架构检查通过。

## v0.44.9 - 2026-09-07

### 修复

- 修复两台 Windows 设备用不同 URL 登录同一服务器时互相发现不了的问题（issue #369：`no LAN peer is online`）：LAN 服务器指纹之前对 `server_url` 逐字节哈希，两台设备经不同入口（内网 IP / 主机名 / localhost / 登录 URL 与 Site_Url 不一致）接入时指纹不同，发现公告在 `record_peer` 被静默丢弃。现在指纹对同服务器 URL 归一化（scheme/host 大小写、默认端口、尾斜杠、query/fragment），localhost↔127.0.0.1 等价，同时保留主机与 scheme 区分不同服务器。
- 为 Windows 添加 LAN 入站防火墙放行规则（`RocketX LAN P2P`，程序级，仅域+专用网络配置文件）：Windows 防火墙默认拦截入站 UDP 45826 与随机 TCP 监听端口，且 Tauri 应用不会弹出浏览器式「允许访问」对话框——这是 P2P 发现失败的另一常见根因（即使两台设备 ping 得通）。LAN 服务启动时幂等添加，失败仅记录日志不阻断。
- LAN 诊断日志回归同步覆盖率：v0.44.8 候选的门禁曾因诊断日志新增防火墙行导致旧的行数断言失败而撤回，本版随指纹/防火墙修复一起把断言更新为适配后的行为。

### 验证

- 新增 5 项 LAN 指纹归一化回归（同服务器 URL 变体归一、不同服务器保持隔离、localhost 别名、默认端口剥离、scheme 区分）；Rust 177 passed（4 ignored）；LAN 协议回归 10 passed。

## v0.44.8 - 2026-09-07

### 修复

- 修复两台 Windows 设备用不同 URL 登录同一服务器时互相发现不了的问题（issue #369：`no LAN peer is online`）：LAN 服务器指纹之前对 `server_url` 逐字节哈希，两台设备经不同入口（内网 IP / 主机名 / localhost / 登录 URL 与 Site_Url 不一致）接入时指纹不同，发现公告在 `record_peer` 被静默丢弃。现在指纹对同服务器 URL 归一化（scheme/host 大小写、默认端口、尾斜杠、query/fragment），localhost↔127.0.0.1 等价，同时保留主机与 scheme 区分不同服务器。
- 为 Windows 添加 LAN 入站防火墙放行规则（`RocketX LAN P2P`，程序级，仅域+专用网络配置文件）：Windows 防火墙默认拦截入站 UDP 45826 与随机 TCP 监听端口，且 Tauri 应用不会弹出浏览器式「允许访问」对话框——这是 P2P 发现失败的另一常见根因（即使两台设备 ping 得通）。LAN 服务启动时幂等添加，失败仅记录日志不阻断。

### 验证

- 新增 5 项 LAN 指纹归一化回归（同服务器 URL 变体归一、不同服务器保持隔离、localhost 别名、默认端口剥离、scheme 区分）；Rust 177 passed（4 ignored）。

## v0.44.7 - 2026-09-07

### 变更

- LAN P2P 直传失败提示改为可排查的中文指引（issue #369 配套）：Rust 通道返回的英文错误（`no LAN peer is online for this user` / `no LAN peer candidate is available` / `LAN service is not running` / 连接失败）现在映射为分步排查提示——未发现对方设备时提示确认双方在线且在同一网段并导出诊断日志；找到设备但连接不可达时提示检查两端防火墙；并保留原始错误摘要。现场复测不再需要查英文串才能定位卡层。

## v0.44.6 - 2026-09-07

### 修复

- 修复灯箱给普通图片加整幅白边的问题（issue #386）：v0.44.5 让灯箱舞台整体使用白色承载，PNG 等不透明图片四周出现大块白边，效果很差。现在白色承载只垫在图片实际显示框（按解码尺寸等比缩放），透明 SVG 的黑色图形仍有白色对比底，普通 PNG 的白底恰好被图片覆盖、不外露；舞台背景恢复透明。新增 1×1 不透明 PNG 的桌面 UI 回归（放大显示、白底贴合图片显示框、舞台非白底）。

## v0.44.5 - 2026-09-06

### 修复

- 修复点击缩略图放大后「看不到图」的问题（issue #382 第二轮）：灯箱舞台之前按图片固有尺寸收缩（`inline-flex max-w/max-h`），小图（如 24×24 的 SVG 原图）在黑色遮罩里只显示一个 24px 的承载块，放大前后几乎没有区别。现在舞台固定为视口级画布（`86vh × 92vw`）并用 `object-contain` 等比缩放，任意尺寸的原图都会放大展示；新增 24×24 favicon.svc 场景的桌面 UI 回归。

## v0.44.4 - 2026-09-06

### 修复

- 修复真实 Rocket.Chat 缩略图链路中 SVG 仍显示「图片装载失败」的问题（issue #382 第二轮）：服务端把 SVG 缩略图转成 PNG，但 URL 仍是 `.svg` 且响应头可能谎报/缺失 MIME；此前按「声明 Content-Type → URL 后缀兜底」标记 blob，PNG 字节被按 SVG 解码必然失败。现在图片 blob 一律按文件头魔数嗅探真实格式（PNG/JPEG/GIF/WebP/BMP/SVG），再回退声明 MIME 与 URL 后缀；新增 6 项回归与桌面 UI 谎报 Content-Type 用例。该修复只影响客户端渲染，不绕过服务端上传类型策略。

## v0.44.3 - 2026-09-06

### 修复

- 修复发布门禁发现的跨平台编译问题：上传取消注册表（`UPLOAD_CANCEL_FLAGS`）在全部平台使用 `std::sync::OnceLock`，但导入被 `#[cfg(windows)]` 限定，Linux/macOS 构建无法编译；现在 `OnceLock` 无条件导入，`VecDeque` 保持 Windows 专用（通知点击队列）（v0.44.2 候选因此未发布，本版承接其全部内容）。

## v0.44.2 - 2026-09-06

### 修复

- 修复发布门禁要求的 Rust 格式化问题，确保跨平台桌面构建可以继续执行（v0.44.1 候选因此未发布，本版承接其全部内容）。

## v0.44.1 - 2026-09-06

### 修复

- 修复右下角通知卡片点击后跳转不到提示位置的问题（issue #381 第二轮根因）：点击可能发生在 WebView 监听器注册、登录恢复或聊天状态就绪之前，事件被静默丢弃。桌面端现在把通知点击写入 FIFO 待处理队列（上限 32 条、满时淘汰最旧），前端就绪后循环补拉并按序定位；新增桌面 Rust 与前端契约测试。
- 局域网发现与候选连接全链路写入独立诊断日志（`rocketx::lan_diagnostics`，随桌面日志持久化）：广播发送数量、候选来源与信任状态、逐候选连接成败——现场复测再失败时可直接定位卡在哪一层（issue #369 配套，复测步骤见 issue 回评）。

### 新功能

- 文件传输进度与控制（issue #385）：桌面下载流式分块、文件卡片实时百分比、下载中可取消（超过 512MB 自动退回整流直写防内存膨胀）；上传全链路贯穿取消——网页 fetch 直接中断、大文件 spool 路径块间中止、桌面上传改用 Rust 计数流 + Tauri Channel（200ms 推送 loaded/total）+ `cancel_native_upload` 真实断开在途请求；网页上传经 XHR 显示真实百分比。发送 toast 显示整体百分比（多文件跨文件累计）与「取消」按钮，覆盖全部三条上传路径。

### 验证

- 桌面 Rust 172 项测试（含通知队列、非法目标、计数流编译）通过；issue-355 守卫更新为断言计数流实现（保持「磁盘句柄流式、不经 WebView IPC」约束）。
- 全量回归 1074 项（含 file-transfer、issue-381-notification-click、lan-protocol 新增用例）、真实 Rocket.Chat 8.6.1 冒烟 56 项、Web 类型检查与生产构建、发布合同测试通过。
- 网页端上传取消与百分比经 computer-use 实测（64MB 上传 4%→100% 连续递增、取消后无文件落地）。

## v0.44.0 - 2026-09-06

### 新功能

- 斜杠命令全面落地：30 个命令逐项定策——纯文本类（/shrug 等 5 个）客户端改写直发，参数化命令（/invite /kick /create /join /topic /status 等）一律弹出图形界面（参数作预填值，不再要求手打 `@用户名` 语法），无 REST 端点的（/ban /unban）保持服务端转发；未知命令拦截并自动建议最近似命令。命令说明全量规范中文，并对服务端命令表做覆盖断言，杜绝 `Slash_Xxx_Description` 之类的键名露脸。
- 原生投票（`/poll`）：对话框创建（2-9 个选项、可多选），聊天内投票卡片点数字表情计票，发起人可结束；票以表情回应存储，**官方 Rocket.Chat 客户端用表情也能参与同一套计票**（已双客户端实测互通）。
- 原生消息看板（`/kanban`）：频道级三列看板（待办/进行中/已完成），消息右键一键收纳成卡片，拖拽或箭头移动；数据以「根消息 + 话题事件流」存服务端，成员实时共享，不刷屏主频道。
- 原生值班表（`/oncall`）：按日期/班次排班，实时共享，可一键发布文本快照到频道。
- 团队功能常规入口：聊天区头部「消息看板」按钮、群信息面板「团队值班表」、Composer 工具栏「发起投票」与命令帮助（`/help` 或 `Ctrl+/`）。
- 应用 SDK（@lusipad/rocketx）新增 `chat.react` / `chat.send`（话题回复 + 自定义附件）/ `chat.threads` 三个能力与 `message.updated` 实时事件，第三方应用可做出投票、看板同类功能。

### 变更

- 消息内容事件桥加权限门控：`message.received` / `message.updated` 只推给获得 `chat:read` 授权的应用，修复零权限应用可收消息内容的漏洞。
- 「加入频道」支持浏览模式：无需先输入关键字即可浏览服务器公开频道（修复 directory 对 channels 类型排序参数被服务端拒收的问题）。
- 删除与原生命令撞名的示例应用（poll/kanban/oncall，原为本地存储假数据）；`create-rcx-app` 对未知模板名给出明确报错。
- 消息永久链接组装统一收敛到 SDK 的 `buildMessagePermalink`；话题消息拉取自动翻页，看板/值班表长事件流不再被单页截断。

### 验证

- 全量回归 1062 项、真实 Rocket.Chat 8.6.1 冒烟 56 项（含双账号投票互通断言）、release-contract 与发布资产合同测试通过；Web 生产构建通过。
- 双客户端互通实测：官方网页端（zhangsan）投票 → RocketX（admin）卡片实时 2 票；功能截图验收 9/9 通过。

## v0.43.28 - 2026-09-04

### 修复

- 修复透明 SVG 原图在桌面端放大预览中因黑色图形叠加黑色灯箱背景而“加载成功但看起来空白”的问题；灯箱现在提供白色承载背景，并新增透明黑色 SVG 回归覆盖（issue #382）。

### 验证

- 真实 Rocket.Chat SVG 原图响应确认保持 `image/svg+xml`；目标 UI 回归、完整 UI、Web 类型检查及图片缓存回归通过。

## v0.43.27 - 2026-09-04

### 修复

- 修复 Windows 多网卡、VPN 或虚拟网卡环境下 LAN P2P 发现仍可能只走默认路由、导致发送端找不到对方的问题；现在每个 IPv4 网卡都会按自身子网定向广播，同时保留组播和全局广播兜底，并在网卡变化后自动刷新（issue #369）。

### 验证

- 新增定向广播网络计算测试；桌面端 Rust 单测、LAN/Web 回归、全仓库类型检查通过。
- 真实双机 Windows 多网卡/VPN 复测仍需在发布包上完成；在拿到现场结果前继续保持 issue #369 开启。

## v0.43.26 - 2026-09-04

### 修复

- 修复 Rocket.Chat 将 SVG 缩略图转换为 PNG、但缩略图 URL 仍以 `.svg` 结尾时，Windows 桌面端把 PNG 字节误标为 SVG 并显示“图片加载失败”的问题；文件读取现在按服务端响应的真实 `Content-Type` 恢复 Blob MIME（issue #382）。
- 本地 Docker 联调环境允许上传 SVG；外部 Rocket.Chat 若按安全策略禁止该类型，客户端会明确提示联系管理员调整上传策略或压缩为 ZIP，不伪造 MIME 绕过服务器限制。

### 验证

- 使用真实 Rocket.Chat 8.6.1 验证 SVG 上传成功，原图与 PNG 缩略图均可读取；自动化覆盖 PNG 响应配 `.svg` URL 的 Tauri MIME 丢失场景。

## v0.43.25 - 2026-09-03

### 修复

- 修复同一 P2P 设备经 mDNS 暴露多个网卡地址时只尝试一个地址的问题；现在保留所有候选端点，优先尝试已信任和 UDP 实际来源地址，并在连接失败后回退到下一地址（issue #369）。
- 修复同一用户有多台设备时，握手成功后文件发送可能重新选择另一台设备的问题；发送端现在绑定实际完成签名握手的设备。
- 修复桌面端 SVG 附件缺少 MIME 时无法显示、HTML 附件预览边界以及通知点击话题回复定位错误的问题（issues #381、#382、#383）。

### 验证

- 桌面端 Rust 单测 168 passed、4 ignored；全量回归 1031 passed；纯函数测试 237 passed；UI 测试 115 passed、3 skipped；Web 类型检查、生产构建、架构边界与 Codex 协议检查通过。
- 两台真实桌面设备（尤其是 Windows 多网卡/VPN 场景）仍需用本版复测；在拿到现场结果前继续保持 issue #369 开启。

## v0.43.24 - 2026-09-03

### 修复

- 修复局域网 P2P 传输在同一设备同时被 UDP 和 mDNS 发现时可能连接到 VPN/虚拟网卡错误地址的问题；优先保留 UDP 实际可达地址，同时继续执行服务器指纹、设备身份和签名握手校验（issue #369）。
- 恢复 Windows、macOS 和 Linux 三平台交付，发布本版桌面包供两台设备进行真实 P2P 复测。

### 验证

- LAN/Web 回归 15 passed；桌面端 Rust 单测 167 passed、4 ignored；全量回归 1031 passed；Web 类型检查与架构边界检查通过。
- 两台真实桌面设备（尤其是 Windows 多网卡/VPN 场景）尚未在本地完成复测，发布后需根据实测结果关闭或继续跟进 issue #369。

## v0.43.23 - 2026-09-02

### 新增

- 补齐 App SDK 的类型化开发面：提供 `app`、`chat`、`rooms`、`users`、`files`、`lan`、`storage`、`net`、`native`、`ui` 和 `config` 命名空间快捷 API，并为稳定 Bridge 事件提供类型映射；原有 `bridge.call()` 继续保留。
- 新增 `app.info` 能力和 `app:info` 权限，应用可读取自身脱敏元数据与实际授权权限，不会获得入口路径、配置变量名或其他应用信息。
- `rcx-app dev` 的 mock Bridge 覆盖安全的类型化 SDK 能力，支持本地预览验证聊天、文件、配置、存储、局域网发现和确定性网络响应；签名 native service 仍要求真实宿主。

### 修复

- `users.read(rid)` 和 `files.list({ count })` 现在由宿主实际执行房间边界与数量限制，避免 SDK 参数与运行时行为不一致。
- App manifest 支持显式声明 `config.env` 与 `config.secrets`；普通配置只按声明读取，密钥只注入签名 bundled native service，不返回给 iframe/worker。

### 验证

- 全量回归 1030 passed、纯逻辑 237 passed；App SDK、CLI、Web 类型检查与构建、App 生态、架构边界和 Codex 协议检查通过。

## v0.43.22 - 2026-09-01

### 修复

- 修复相同版本或更旧版本仍在启动时提示升级的问题；版本比较统一以运行时版本为准，任一侧版本号无法解析时判定为「无更新」，不再把缺失的当前版本当成 0.0.0（issue #376）。
- 修复发送大文件（如 500MB）报 `Invalid array length` 的问题；桌面端超过 8MB 的内存文件先分块落盘，再由 Rust 从磁盘流式提交给 Rocket.Chat，拖拽、粘贴与转发重传都走这条通道（issue #377）。
- 修复创建群并添加成员后群信息仍显示旧人数、旧成员的问题；群信息面板改为直接读取成员 store，并在房间人数变化时强制重拉成员列表（issue #375）。
- 修复超长共享路径卡片把聊天区顶出横向滚动条的问题；路径卡片改为可断行并最多显示两行，消息气泡允许收缩（issue #378）。

### 验证

- 本地回归 1027 passed、纯逻辑 237 passed、Playwright UI 112 passed / 3 skipped、类型检查、生产构建、架构边界与 Codex 协议检查通过；新增 issue #378 的真实浏览器溢出回归（修复前 981px > 634px 可复现横向滚动条）。

## v0.43.21 - 2026-09-01

### 修复

- 修复群信息面板人数与实际成员数不一致的问题；成员加载成功后优先使用完整成员列表计数（issue #375）。
- 增加应用内桌面通知开关；关闭时停止 RocketX 自身通知，不伪造操作系统权限状态（issue #374）。
- 右键菜单“创建讨论”支持命名，默认从消息正文生成可编辑标题。
- “Codex 提取为待办/工作项”在当前话题中读取根消息和回复，并为提取器提供作者、时间和有界上下文；读取失败时回退到当前消息。

### 验证

- 本地回归、纯逻辑、UI、类型检查、生产构建、Rust、架构边界、插件生态和 Codex 协议检查通过。

## v0.43.20 - 2026-08-31

### 修复

- 修复登录恢复和密码登录等待业务 MCP 会话、在线状态写回导致启动页阻塞的问题；登录先进入已登录态，MCP 与状态写回后台执行，退出和换账号时再等待清理。
- 修复桌面通知权限查询在 IPC 暂不可用或重启后状态显示失真的问题；缓存最近一次原生权限结果，不依赖 WebView2 的 `Notification.permission`。
- 修复 Windows 多网卡或防火墙环境下局域网设备发现失败的问题；发现同时发送 IPv4 组播和同网段广播，并保留设备指纹与签名握手校验。

### 验证

- 启动、通知权限和 LAN 专项回归通过；完整 Web 回归、类型检查、生态检查、插件打包和 Rust 单元测试全部通过。

## v0.43.19 - 2026-08-29

### 修复

- 全面补齐本地用户、群组、备注名、会话、转发目标、快捷搜索和发送人筛选的拼音检索；中文人名可用全拼或首字母查找。
- 私聊和多人私聊支持引用会话外用户：候选显示「不在会话中」，只插入提及文本，不邀请、不广播；普通群聊继续显示「非群成员」并在发送前邀请。
- 修复私聊目录候选被客户端二次拼音过滤误删的问题，并保持服务端搜索结果优先。
- 局域网 P2P 仅在用户点击直传入口后执行一次握手，首次握手可使用发现公钥建立信任，不通过聊天消息交换设备密钥。

### 验证

- Web 类型检查通过；Playwright UI `111 passed, 3 skipped`；完整回归 `1010 passed`；拼音搜索、私聊提及和 LAN/P2P 专项回归全部通过。

## v0.43.18 - 2026-08-29

### 修复

- 修复首次局域网直传握手无法建立信任的问题：双方使用广播公钥完成双向签名校验，成功后在本地固定设备公钥，不再通过 Rocket.Chat 消息传递 key。
- 修复局域网候选设备已发现但因尚未固定信任而无法探测的问题；文件直传入口现在可以直接触发首次握手，并继续显示「局域网直传」标记。

### 验证

- 两个独立账号完成大文件局域网直传，559,320,082 字节文件传输成功，接收端显示「局域网直传」，聊天中无内部 key 或控制消息。

## v0.43.17 - 2026-08-28

### 修复

- 修复发布门禁要求的 Rust 格式化问题，确保跨平台桌面构建可以继续执行。

## v0.43.16 - 2026-08-28

### 修复

- P2P 局域网直传改为聊天输入区显式入口：点击后先与一对一私聊对象握手，成功后才选择文件；普通消息和普通附件不再自动通过 LAN 发送。
- 修复大文件原生上传路径，改由 Rust 从磁盘流式提交给 Rocket.Chat，并正确透传服务器大小限制错误。
- 旧版 LAN 控制消息不再进入聊天内容，避免 Key 或内部控制数据出现在会话中。

## v0.43.15 - 2026-08-27

### 修复

- 全局搜索同时命中多人会话和用户名时，进入该多人会话会自动打开成员面板，定位并高亮命中搜索词的成员（issue #364）。
- 一对一私聊和多人会话也能 @ 不在会话里的人：目录搜到的会话外候选标注「不在会话中」，只插入提及文本、不邀请（对 DM 邀请会另建新会话），对方不会收到 @ 提醒；群聊的「非群成员、发送前自动拉群」行为不变。

### 验证

- `pnpm test:pure`：237 passed；全量回归：992 passed；Playwright UI 111 passed、3 skipped；Rust `cargo test --locked`：162 passed、4 ignored；Web build、typecheck、ecosystem 和 architecture checks 通过；顺带修复 `scripts/test-app-ecosystem.mjs` 在 Windows 上 GNU tar 把盘符冒号误判为远端主机的问题。

## v0.43.14 - 2026-08-23

### 改进

- 完成 Issue #356 本轮架构收敛：Rust 原生宿主按进程、Codex/DSH runtime、LAN 发现与文件传输职责拆分，保留 Tauri command、生命周期和 LAN wire protocol 兼容 facade。
- Rocket.Chat client 将认证、用户、房间、消息、文件、搜索、偏好和 emoji endpoint 分域，共用统一 request context 与 capability snapshot；公开 `RcRestClient` API 不变。
- 本地数据增加 schema 注册、版本迁移计划与 dry-run、备份/恢复和失败回滚，未知 key、未来版本和 scope 冲突显式拒绝。

### 验证

- Rust `cargo test --locked`：162 passed、4 ignored；`pnpm test:pure`：237 passed；全量回归：989 passed；Playwright UI 111 passed、3 skipped；Native lifecycle、Web build、typecheck、ecosystem 和 architecture checks 通过。

## v0.43.13 - 2026-08-23

### 新功能

- 应用启动、Kernel、聊天、Codex/DSH 管家和桌面原生宿主改用统一的生命周期边界，账号切换、退出和运行时崩溃后的资源回收更可控。
- Rocket.Chat 客户端补充能力协商、按领域访问入口和实时网关；待办、日历、偏好与通知数据增加版本、账号作用域、损坏隔离以及备份恢复能力。
- 恢复 Windows、macOS 和 Linux 三平台交付的架构护栏与发布前验证，继续保持现有 IPC、Rocket.Chat 和存储键兼容。

### 修复

- 修复设置页在领域客户端调用中丢失运行时上下文导致偏好加载失败的问题。
- 修复浏览器端待办数据升级为版本 envelope 后 UI 读取旧数组格式的兼容问题。

## v0.43.12 - 2026-08-22

### 修复

- 打开 RocketX 的 DSH 管家页面时，支持 `--no-open` 的 DSH 运行时不再额外打开系统浏览器主页；旧版运行时继续使用兼容参数。
- 消息正文中的 UNC 共享路径改走桌面原生命令并校验主机、共享名和路径格式，修复 #357 的路径打开问题。

## v0.43.11 - 2026-08-22

### 新功能

- 团队配置支持共享联系人备注；个人已有备注优先，团队配置只补齐缺失项。

### 修复

- 局域网文件卡片改用桌面原生命令打开，并校验本地文件路径，修复打开权限不足。
- SMB 共享目录更新移出 UI 线程，修复 Windows UNC 路径大小写导致的误拒绝，并为启动前失败保留更新结果。
- Desktop CI 产物上传收窄到实际 bundle 目录，避免递归扫描 DSH 运行时依赖产生错误注释。

## v0.43.10 - 2026-08-21

### 新功能

- 专注模式（daily-loop 规格 v1，`docs/specs/daily-loop.md`）：导航栏一级入口发起专注会话（25/50/90 分钟或不限时，可延长、可提前结束）。专注期间通知强制走聚合规则——禅模式的穿透白名单（@我、私聊、关键词、P1）照常生效，任务栏停止闪烁；在线状态自动切为忙碌，结束或到点后恢复进入前的状态。结束时弹出消化卡片，报告本次攒下的消息数、涉及会话数与穿透条数，可一键去消息处理。应用重启视为会话结束，状态由启动时的状态偏好自愈。
- 备注名导入导出：设置 → 侧栏可把联系人备注导出为 JSON 备份或迁到别的设备，导入只补缺、不覆盖已有备注。文件只含人的备注（`u:` 键；会话备注的 rid 换服务器即失效，继续走账号同步通道，不进导出文件），导入旧版整表导出文件时会话备注自动跳过并提示条数。
- 超长消息折叠：超过半屏（按当前窗口高度折算）的消息默认折叠成预览，点「展开全部」查看全文，可再收起。设置 → 消息 提供开关（默认开）与折叠时机（半屏/一屏/两屏），随账号跨设备同步。

## v0.43.9 - 2026-08-21

### 修复

- Windows 安装器/卸载器在替换文件前先清扫仍从安装目录运行的进程（按可执行路径匹配，最多等待 10 秒），修复旧版卸载时杀进程超时或 full 私有运行时（node.exe 等异名进程）占用安装目录导致的「Unable to uninstall」升级失败。

## v0.43.8 - 2026-08-20

> `v0.43.7` 候选因发布文档门禁（compatibility matrix 版本句未同步）失败而停止发布；不可变标签保留为未发布候选，正式 Latest 从本版本继续。

### 改进

- 通知提示音功能落地：新消息弹出通知时按「提示音音量」设置播放短促提示音（WebAudio 合成，无音频资源依赖），通知被抑制或音量为 0 时不发声；移除从未生效的 `convertAsciiEmoji`/`hideUsernames` 残留偏好键。
- App/插件桥的 `chat.postMessage` 不再对超长文本直接报错，改为与用户输入框一致的按 `Message_MaxAllowedSize` 自动分段顺序发送。
- 局域网文件直传增加可配置大小阈值（默认 50 MB，设置页可选 10/50/100 MB、1 GB 或「任何文件」）：小文件直接走 Rocket.Chat 上传，省去 P2P 握手开销；首次直传成功给一次性说明，之后静默自动路由。
- 消息文本中的 UNC 共享路径（`\\主机\共享\...`）渲染为可点击卡片，点击弹确认框（明确提示将连接的局域网主机）后用系统默认程序打开；仅桌面端，Web 端提示不可用。

### 修复

- 文件上传补上客户端预检与零拷贝：超过服务器 `FileUpload_MaxFileSize` 的文件在发送前直接提示上限值（不再先读进内存再被服务端拒绝），multipart 改为 Blob 直传消除两倍内存拷贝，服务端超限错误会透出明确提示。（#355）
- SMB 共享目录的自动更新：更新 helper 改用独立文件名 `rocketx-update-helper.exe`，不再被 NSIS 的进程检查按主程序映像名误杀；安装启动失败（如取消 UAC 授权）与安装器真实退出码分开报告并附输出摘要，不再笼统报「退出码 1」。（#354）
- 应用内 AI 会话的 `rocketx_business` 房间数据工具注入修复：ADO 配置同步失败且凭据已清空时，凭据门闩不再永久关闭，工具按能力降级返回 not_configured 而不是整体消失。（#309）
- 局域网直传的断网兜底修复：Rocket.Chat 上传失败（断网/5xx）或文件超上传上限时无视大小阈值自动改用局域网直传重试，恢复断网时小文件互发能力；阈值只管在线时的选路。
- 局域网直传的文件消息在收发双侧都显示「局域网直传」标记（接收方此前误显示「待补发」）；文件从未经过服务器，引用、转发、多选合并转发、置顶、复制消息链接等依赖服务端的操作对这类消息不再开放。
- Windows full 包启动提速：DSH/Codex 运行时探测移出主线程（探测期间窗口不再冻结）并并行化；内置 DSH 运行时归档的校验哈希按文件大小与修改时间缓存，不再每次启动全量 sha256；首屏渲染不再等待 AI 运行时探测完成，探测就绪后再初始化内核。
- 服务器版本提示 `2015` 不再被错误归入 legacy（api-version 5.0）：TFS 2015 只接受 1.0，现在会正确映射并通过真实连接验证；2017/2018 同时独立成档（3.0/4.1，按微软支持矩阵，未经真实服务器验证）。
- 会话列表右键菜单不再被程序化滚动（在线状态/未读刷新引起的列表自滚）瞬间关闭；用户滚动滚轮或触摸滑动仍会正常关闭菜单。
- 设置页的在线状态按钮在自动离开等外部状态变化时实时同步高亮。
- 清理前端从未调用的 Tauri 命令（`butler_todo_get`、`butler_todo_overdue`、`codex_agent_workspace`、`lan_identity_get`）。

## v0.43.6 - 2026-08-19

### 改进

- 发送超过服务端 `Message_MaxAllowedSize` 的长文本时自动按段落拆分成多条顺序发送，不再直接报“过长”；引用前缀保留在第一段，线程回复语义不变，中途失败会停止后续分段并提示。（#349）
- 私聊（含多人私聊）恢复 @ 提及：@ 按钮与输入候选可用，但不会触发全局目录搜索，也不再提供“通知所有人/通知在线成员”广播项。（#353）
- 设置页新增「导入历史备注」：换服务器地址（如 IP 变化）后被账号隔离归档的旧备注可以一键合并回来，已有的同名备注不会被覆盖，导入后同步到服务端。（#350）
- 系统已安装的 DSH 版本校验从精确匹配 0.1.0-rc.6 放开为 semver 最低版本校验（>= 0.1.0-rc.6，兼容 `1.0.0rcalpha07` 这类无连字符写法）；高于验证版本的构建只告警不阻断。bundled 运行时仍精确锁定 0.1.0-rc.6。（#352）

### 修复

- 设置页「自动离开」开关补上执行逻辑：无操作超过设定时长（下限 30 秒）自动把状态置为「离开」，恢复操作后回到「在线」；只在当前状态为「在线」时生效，自动离开期间手动改过的状态不会被回滚，也不会被记为下次启动的显式状态偏好。
- 反向 MCP 新增只读工具 `rocketx_read_attachment`，外部 AI 工具可凭站内 `/file-upload/` 路径读取附件原图（图片以 base64 image content 返回，上限 10MB，拒绝站外 URL 与目录穿越）。（#347）
- 备注名改为随账号同步到 Rocket.Chat 用户偏好，重装或换设备登录后依然有效；localStorage 仅作缓存，首次登录自动把本机已有备注迁移上传。（#350）
- 消息通知等偏好选项增加本机镜像兜底：成功写入服务端的修改会记录到本机，重启后服务端读取失败时不再静默回退默认值。（#351）
- 用户偏好读写适配 Rocket.Chat 8.6：写入优先走 DDP `saveUserPreferences`（REST `users.setPreferences` 在 8.6 拒绝自定义键），读取改用 `users.getPreferences`（8.6 的 `users.info` 不再返回偏好）；旧版本服务器走回退路径不受影响。（#350, #351）
- Azure DevOps Server 的 PowerShell 脚本在 Windows PowerShell 5.1 下不再吞掉真实错误：预加载 `System.Net.Http` 程序集，401 等服务器响应能正常透出为可读诊断。
- 服务器版本提示 `2015` 不再被错误归入 legacy（api-version 5.0）：TFS 2015 只接受 1.0，现在会正确映射并通过真实连接验证。

## v0.43.5 - 2026-08-17

### 修复

- DSH 房间会话与共享托管不再把 `DEEPSEEK_API_KEY` 当作唯一启动门禁；RocketX 沿用 DSH 当前选择的 provider、模型和凭据，并在真实调用失败时展示原生诊断。
- 私人房间 DSH 会话在控制器中断后会清理失效的审批与问题，同一原生会话可重复聚焦；房间 AI 打开时不再遮暗或阻断主聊天，也不重复显示悬浮按钮。
- 对话中的 Markdown、表格与代码块会使用容器可用宽度；窄窗口仍只在宽内容内部横向滚动。
- 共享 AI 的超长回复会读取 Rocket.Chat 的 `Message_MaxAllowedSize` 并顺序分段，保留 Unicode、代码围栏、列表与缩进语义；机器人已发送部分内容后不会切换为宿主账号继续发送。
- Debug 构建不再自动检查正式发布源，避免开发窗口出现生产版升级提示；正式版的版本比较规则保持不变。

## v0.43.4 - 2026-08-17

### 修复

- 修复 Unix 平台发现 npm/pnpm 全局 DSH 时重复使用 `HOME` 路径导致的 Rust 编译错误，恢复 macOS universal 与 Linux 发布构建；Windows Slim、MSI、Full 的 DSH 发现与卸载保护语义保持不变。
- 私人房间 DeepSeek 改用独立临时目录；缺少 API Key 时可从错误页直接打开 DSH 配置，不再要求进入管家工作区。
- 新设备没有托管项目时，可在 AI 托管开启面板直接选择本地目录并添加项目，不再跳转到另一个页面寻找入口。
- 对话中的富 Markdown、AI 托管回答和 Codex transcript 使用更宽的文档区域；普通正文保持可读列宽，表格和代码块可利用宽屏并在窄窗口横向滚动。

## v0.43.3 - 2026-08-17

### 修复

- 桌面端统一支持 HTTP 与 HTTPS Rocket.Chat 连接，不再只放行单一传输方案。
- HTTPS 连接改用系统证书信任链校验，不再通过关闭证书校验来放行桌面登录。
- 桌面登录移除额外的 WebView Origin 头，避免与服务端传输和鉴权策略冲突。
- 登录错误改为按网络、服务端响应、证书与凭据阶段分类，并在界面上脱敏显示可操作的诊断详情。
- Slim 安装包补齐 pnpm 全局 DSH 的发现，并在系统 DSH 缺失时给出安装固定版本或改用 Full 安装包的明确提示；卸载或换装只清理 RocketX 私有运行时，不触碰 npm/pnpm 全局 DSH。

## v0.43.2 - 2026-08-17

### 改进

- 管家与私人房间 AI 的流式 Markdown 改为稳定的渐进块渲染，吐字和完成时复用同一条消息节点，不再先显示原始 Markdown、再整篇重排。
- 管家中的共享托管项与房间托管侧栏继续引用同一条 session，支持打开房间、恢复和结束；私人房间 AI 保持用户独享，不与共享托管混用。
- 管家页将共享托管按项目折叠分组，并从个人项目历史中去掉同一条托管线程；房间侧栏和输入区的宽度、字号与层级也重新收紧。

### 修复

- 共享 AI 托管继续按房间成员权限开放，而不是只允许全局管理员、机器人或房间管理角色。
- 可读的托管正文只用于展示；跨客户端宿主仲裁只接受 RocketX 正式开启流程写入的租约消息标识或自定义字段，普通成员手工复制相同文案不会占用托管。
- 启动级 Codex / DSH / 无 AI 选择、`@ai` 候选与共享托管测试夹具继续对齐，避免把 Web 默认无 AI、私人会话和共享托管混在一起。
- 回归测试补上 shared session identity、启动入口、停机、滚动和 UI 流程覆盖。

## v0.43.1 - 2026-08-16

### 修复

- Web 端在没有本地 Codex / DSH 执行引擎时，继续保留共享 AI 托管、`@ai` 候选和同一套信息架构；只禁用本地执行，不再错误默认激活某个后端。
- 共享托管状态卡改为纯可读正文，原版 Rocket.Chat 不再显示 HTML 注释或 URL 编码租约 JSON；RocketX 继续兼容旧标记卡片，但只有经服务端确认的全局管理员、机器人账号、群主、群管理员或负责人发布的短期租约才能参与宿主仲裁，普通房间文字不再能伪造托管状态。
- UI 测试夹具显式选择 Codex 或 DSH 执行引擎，避免把“网页端默认无 AI”与需要本地运行时的场景混在一起。

## v0.43.0 - 2026-08-16

### 核心改造

- 桌面 AI 改为启动级 Codex / DSH / 无 AI 三选一，保存后重启生效，同一进程不热切换也不双开；slim 首次按本机可用性自动选择，两者都有时优先 DSH，Windows full 先验证固定内置 DSH，损坏或缺失时再按实际可用性回退 Codex 或无 AI。管家、私人房间 AI、共享 AI 托管和消息交接统一继承该选择。
- DeepSeek 管家直接在 RocketX 外壳中安全嵌入官方 DSH Web；DSH 原生页面继续负责私人会话、模型、Agent、权限和凭据，RocketX 只管理进程、loopback 宿主、房间入口与共享托管 controller。
- 明确分离私人房间 AI 与共享 AI 托管：私人会话按服务器、账号和房间隔离且不向群发送消息；共享托管仍对房间成员可见，并在房间侧栏与管家全局视图引用同一条 Codex Thread / DSH Session，不复制 transcript，也不重复启动 AI。

### 新增

- 管家统一展示共享托管会话的房间、项目、状态和当前任务，并提供打开房间、恢复与结束；已结束会话以只读方式读取原 Harness 历史。
- 开启共享托管时可为本次会话选择 Codex 模型、推理与权限，或从 DSH 原生目录选择模型、推理、Agent 与权限；配置随原生会话保存和恢复，不覆盖 Codex 管家默认值，DSH 显式模型选择遵循上游的后续默认语义。
- Composer 与话题回复新增原生 `@ai` 候选，仅在当前作用域存在有效共享托管时出现，并复用鼠标、方向键、Enter、Tab 与 Escape 交互。
- 默认贴纸扩充为 21 张静态 Twemoji 与 3 张 Noto 动图；个人导入、上传和接收链路保留 GIF MIME 与原始动图字节。

### 改进

- 无说明文字的内置贴纸使用带所有权标记的 Rocket.Chat 自定义表情 shortcode，让原版 Rocket.Chat 也能显示透明贴纸和 GIF；无管理权限或命名冲突时回退现有图片附件路径。
- AI 托管完整回答使用更接近 Codex 的宽版 Markdown 文档流，私人房间 AI 保持自然对话形态并提供逐条复制；流式阶段继续使用稳定纯文本，避免吐字闪烁。
- 移除 RocketX 自绘 DSH 设置与会话副本，凭据按钮和配置能力回到官方 DSH Web；全局交接在上游尚无输入注入协议时复制提示词并打开原生页面。
- 首屏后空闲加载拼音字典，非首屏页面和房间面板按需加载，减少启动静态依赖与首屏阻塞。

### 修复

- DSH 改为单 Host、多 Session、多连接租约，并安全迁移旧单体 session frame，避免多个 writer 造成 `seq gap` 与损坏会话日志。
- 多设备同时声明同一共享托管时按稳定规则选出唯一宿主；有效远端租约会阻止本机旧会话重复恢复或再次响应 `@ai`。
- DeepSeek 托管附件进入 DSH 暂存路径，不再误调 Codex 附件命令；DSH 子进程过早退出时展示真实诊断。
- 房间 AI 面板宽度受外层对话框约束，关闭后重开继续使用同一条私人原生会话。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64 slim、MSI 与 full，macOS universal，以及 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件；Windows updater 继续指向 slim 安装包。

## v0.42.7 - 2026-08-15

### 修复

- 从管家把既有会话交给 Codex App 前会停止 RocketX 的共享 app-server，并以统一操作租约等待连接、定时任务、附件发送、会话创建和管理操作结束；停止运行时到派发 deep link 全程保留所有权，避免 Codex App 提示会话正被其他应用使用。（#338）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.42.6 - 2026-08-15

### 修复

- DeepSeek 管家页的配置入口改为始终可见的弹窗，并在页头展示当前提供方、模型和推理强度；历史会话、新会话及配置刷新期间只展示会话实际使用的模型，且模型元数据读取不再阻塞首条消息。（#334）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.42.5 - 2026-08-15

### 新增

- 上传的 HTML / HTM 附件可在禁用脚本、同源、表单、弹窗与导航权限的严格沙箱中预览；浏览器可解码的常见视频附件经认证读取后使用原生控件播放。（#318）

### 改进

- 普通消息、AI 对话、定时任务结果、Markdown 文件与 Codex Artifact 统一使用完整 Markdown 排版，并分别保持紧凑聊天与宽松文档密度。（#319）
- Azure DevOps 六种层级模板的说明和预览改为从当前过程的真实工作项类型与实际创建结构推导，兼容 Basic、Agile 与自定义层级。（#325）
- AI 管家的共享状态与审批文案保持后端中立；业务入口交给 Codex 时只临时切换当前视图，不覆盖用户显式保存的 Codex / DeepSeek 默认偏好。

### 修复

- AI 管家的 Codex 主任务、房间 Codex 与 DeepSeek 会话会合并高频回答和任务过程的界面刷新；未完成内容保持纯文本，完成后再解析 Markdown，避免吐字时刷屏闪烁，同时不丢失任何分片。
- 图片灯箱下载会在主链接缺失时回退到图片地址，并在没有有效路径时停止无效下载。（#324）
- DSH 业务 MCP 名称超过 32 个字符时会确定性缩短并附加哈希后缀，避免会话启动失败。（#327）

### 工程

- 发布前协议检查使用仓库固定的 Codex CLI `0.144.4`，并清理既存 Rust 格式漂移；对应门禁均恢复通过。

### 发布

- `v0.42.4` 候选在公开前发现上述 AI 管家流式输出问题，因此停止发布；不可变标签保留为未发布候选，正式 Latest 从本版本继续。
- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.42.3 - 2026-08-14

### 新增

- 管家新增独立的 DeepSeek 视图，首次默认打开 DSH 视图并保留既有偏好；直接使用 DSH 的原生会话、历史、模型与提供方、推理强度、Agent preset、权限 preset、审批、问题和凭据能力；房间与话题中的 AI 托管也可以按会话选择 Codex 或 DeepSeek。

### 改进

- 桌面交付改为分层：默认 slim 只探测已安装的 Codex / DSH，不随包携带这两个运行时；系统 DSH 只有在 RocketX 验证为 `0.1.0-rc.6` 时才可用，后续版本需先升级支持线；Windows full 额外把固定的 `@openai/codex@0.144.4`、`@deepseek-ai/dsh@0.1.0-rc.6`、私有 Node 与 OCR 安装到 `%LOCALAPPDATA%\RocketX\resources`，macOS 和 Linux 官方包当前仍是 slim-only。slim updater 不会更新 full 的私有资源。

### 修复

- DSH 固定运行树改为 Windows full 私有资源中的单归档分发，并在首次使用时解压到 RocketX 应用数据目录；默认 slim 不再携带这类资源，避免 Windows MSI 超过 32,767 个文件，也避免 Linux AppImage 的 `linuxdeploy` 扫描 DSH 内部原生库。
- DSH 进程断开时会清理失效的审批、问题和排队消息，并把仍在运行的会话标记为中断，避免旧卡片继续可操作或界面假装任务仍在执行。
- `v0.42.0` 与 `v0.42.1` 候选均未公开发布；本版本补齐三平台打包门禁后再交付完整安装包。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.42.1 - 2026-08-14

### 新增

- 管家新增独立的 DeepSeek 视图，直接使用 DSH 的原生会话、历史、模型与提供方、推理强度、Agent preset、权限 preset、审批、问题和凭据能力；Codex 视图继续保留 Skills、Plugins、Apps、Memory 与 Codex App 接续，两套后端各自展示真实能力。
- 房间与话题中的 AI 托管可以在创建会话时选择 Codex 或 DeepSeek，并分别保存原生 Thread ID 或 DSH Session ID；旧会话继续按 Codex 恢复，不做隐式跨后端迁移。
- DeepSeek API Key 可在 DSH 视图内写入其私有 `DSH_HOME` 凭据文档；模型、Agent 和权限选择直接调用 DSH 原生 RPC，不在 RocketX 中复制一套通用配置或 Provider 管理层。

### 改进

- 当时的正式桌面安装包候选固定携带官方 `@deepseek-ai/dsh@0.1.0-rc.6` 的完整生产运行树，不再要求用户另行下载 DSH 或保留 `deepseek-harness` 源码仓库；这一口径后来被 v0.42.3 的 slim/full 分层取代，当前只对 Windows full 保留私有运行时。
- Codex 与 DeepSeek 使用两套明确的视图和控制器，共用的只有 Rocket.Chat 托管租约、消息上下文、状态与回帖，不再为了后端可换而增加通用 Runtime 抽象。

### 修复

- DSH 进程断开时会清理失效的审批、问题和排队消息，并把仍在运行的会话标记为中断，避免旧卡片继续可操作或界面假装任务仍在执行。
- 修复 Desktop Build 在三平台 Rust 单元测试前未准备固定 DSH 运行时、导致 `v0.42.0` 候选标签无法完成构建的问题；该候选未公开发布。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.41.1 - 2026-08-13

### 改进

- 工作台的“贡献概览”更名为“我的代码”，更准确地表达该页面展示当前用户代码活动的用途。（#311）

### 修复

- 首次开启 AI 托管时会立即打开进度面板，冷启动期间不再表现为界面卡住。（#310）
- 全局快捷键重新注册会等待上一轮注册完成并释放，避免偶发报告快捷键被应用自身占用。（#312）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.41.0 - 2026-08-12

### 改进

- “我的贡献”更名为“贡献概览”，默认显示最近一年的当前 ADO 用户创建 PR；查询继续使用服务端时间范围、每项目分页、有限并发、缓存和取消，避免扩大范围后形成无界扫描。（#307）
- Windows 主窗口隐藏、最小化或失焦时使用 WebView2 官方低内存目标，重新显示或聚焦时恢复正常目标；同口径 Release 实测中，总工作集约下降 13%，GPU 子进程工作集约下降 17%。（#306）

### 修复

- 正式安装版的开机启动项会刷新为当前安装路径并带 `--autostart`，系统登录后静默驻留托盘；Debug 与任意本地 `debug` / `release` 构建不会读取、创建或覆盖系统启动项。（#276）
- 打开会话后持续校验多帧布局变化，图片、卡片等异步内容在后续帧撑高时仍会滚到最新消息，同时保留用户主动阅读历史和消息定位意图。（#299）
- 共享目录更新不再调用未授权的 `plugin:process|exit`；目录清单可省略 Minisign 签名，但安装器会在探测、主进程交接和 helper 安装前以固定 SHA-256 重复校验，GitHub/HTTP 更新仍强制签名。（#304）
- 首次引导在深色主题下改用稳定的深色语义令牌，标题、正文、图标和焦点状态不再出现浅色背景上的低对比文字。（#305）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.40.4 - 2026-08-12

### 修复

- AI 管家执行任务时仍可打开并使用房间 Codex，会话切换不再被旧的全局繁忙判断阻断，后台管家任务继续保留运行状态和输出。（#285）
- 不同房间可以同时运行各自的 Codex 会话；切换房间不会停止、覆盖或串入其他房间的任务状态。（#285）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.40.3 - 2026-08-12

### 改进

- “我的贡献”只统计当前 ADO 用户创建的拉取请求，并按项目分页、限流和去重；移除提交、工作项与仓库全量扫描，降低 Azure DevOps Server 压力并缩短加载时间。（#298）
- 统一界面字号令牌并清理任意像素字号，提升小号辅助文字的可读性，同时保留六档桌面缩放。（#135）
- Codex app-server 冒烟检查改为复用正式握手断言，避免测试协议与运行时协议逐渐分叉。（#285）

### 修复

- 转发含原图链接的消息时优先重新上传原文件，不再错误使用缩略图地址。（#301）
- 原生更新器不再提示同版本或旧版本；点击更新时重新获取有效资源，下载或重启失败时也不会残留永久加载提示。（#300）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.40.2 - 2026-08-12

### 新增

- 管家可以在同一 Codex Runtime 中同时运行多个独立任务与审核；每个线程分别接收输出、审批和输入，刷新或停止其中一个任务不会打断其他任务。
- 工作台新增“我的贡献”，聚合当前 ADO 身份最近两个月的提交、PR 与工作项活动；热力图保持紧凑，明细可追溯，并在服务器能力或扫描上限导致覆盖不完整时明确说明。（#291）
- 看板工作项可以直接交给 AI 处理并带入真实工作项上下文；PR 行默认打开 ADO，AI 审查保留为独立动作。（#292、#296）

### 改进

- 本机 AI 项目统一在管家中管理，团队共享配置与个人执行目录不再混在同一设置页；聊天托管入口按项目名称选择，旧本地目录会安全迁入项目列表。
- 管家消息的标题、列表、代码、表格、引用、链接和段落节奏向 Codex App 对齐，并统一字体层级与宽窄布局。
- 团队配置可直接粘贴受保护的 Azure DevOps 文件链接，也可从 UNC 共享读取；复用当前 ADO 登录或 Token，并兼容 Bearer 认证，不把凭据写进配置文件。
- Codex 运行时探测会逐个检查版本、`app-server` 能力和登录状态，失败后继续选择可用候选；设置页可查看并复制脱敏诊断，手动路径失败时可一键恢复自动检测。（#287）
- 新安装的桌面端默认启用通知与开机启动；自启动保持后台隐藏，普通启动和二次打开仍会显示主窗口。桌面缩放可调并在重启后保留。（#295）
- 共享目录更新会在校验签名和安装类型后自动接管、安装并核对新版本，失败结果在重启后明确显示。（#284）

### 修复

- 贡献页默认只查询最近两个月，并对分页、项目、仓库和 PR 线程扫描设置有界并发与安全上限，避免页面长时间加载或对 IIS 形成请求风暴。
- 启动和已安排任务不再阻塞首屏；到期任务按队列执行，手动编辑项目路径也不会触发 React 重复更新。（#294）
- 打开会话、跨房间定位消息和异步内容撑高时会遵循当前滚动意图，首次进入默认看到最新消息，用户正在阅读历史时不被强制拉回底部。（#143）
- 未知线程的宿主审批请求会立即拒绝，不再挂住当前任务；团队配置来源与本机路径继续按作用域隔离，避免跨账号残留或泄露。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.40.1 - 2026-08-11

### 改进

- 图片发送确认弹窗支持聚焦编辑多行说明，并按主输入框的回车偏好发送；最终说明与图片、回复关系保持在同一条消息中。（#283）
- 房间 AI 在首段输出前持续显示“正在思考”，管家占用运行时时给出准确状态，不再误报“另一个 Codex 正在运行”。（#285、#290）

### 修复

- 管家流式输出不再逐分片重建 Markdown，并关闭消息区浏览器滚动锚定，避免输出时页面上下跳动；同时移除输入区常驻的 AI 托管横幅。（#282）
- 仅宿主托管模式下静默忽略非宿主指令，不再向房间广播“当前 Agent 会话仅宿主可指挥”。（#288）
- 引用普通消息、卡片或文件时，即使 Rocket.Chat 把正文放在嵌套附件中，也会显示可读的引用内容而不只显示用户名。（#289）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.40.0 - 2026-08-10

### 核心改造

- 管家全面切换到 Codex app-server 原生任务模型：直接使用原生 Thread、模型、推理强度、权限、Steer / Queue、刷新与中断语义，不再维护第二套自定义 AI 对话运行时。
- 插件页直接投影 Codex 的 Plugins、Skills 与 Apps 目录；长期记忆改由 Codex Memory 维护，删除 RocketX 自建的画像、学习、Memory 注入和模型 Provider 路由。
- 保留 RocketX 外层导航、消息与确定性工作台；聊天中的共享 Agent、已安排任务和业务能力统一经 Codex 与 Skills 执行。
- 工作区明确分为系统临时会话、系统管家会话和用户托管项目：普通聊天与房间管家使用系统目录，重量级 AI 托管使用独立项目及独立模型、推理设置。

### 改进

- 管家界面按 Codex App 的任务列表、工作区、原生输入卡、审批卡和 Composer 交互重做，并补齐移动端任务抽屉与无横向溢出门禁。
- 已安排任务支持 Codex 原生计划文件、固定时间、时间窗口内按间隔执行、Heartbeat 原线程续接，以及当前页面创建、启停、立即运行和多次运行历史。
- 共享 Agent 与管家任务统一提供“拒绝”“允许一次”“本次任务允许”三档审批；聊天托管可独立选择权限档并默认使用“替我审批”。
- HTML、图片及本地文件结果可在会话内打开 Artifact 预览面板，并支持查看源码、复制、定位文件和交给系统应用或浏览器打开；预览时自动收起项目栏以释放空间。
- 房间内 Codex 改为可持续对话面板，重新打开自动回到最新消息，并提供明确的新会话入口；项目树默认折叠较旧任务并保留重命名、归档和项目移除操作。
- 新增功能规格、能力矩阵、验收映射与文档生命周期标记，历史方案明确标注为 superseded 或 archive。

### 修复

- 网页版不再误调用 Tauri 目录选择器或本地 Codex 命令，明确提示本地执行面仅在 RocketX 桌面端可用；消息与确定性功能保持可用。
- Codex Turn 被中断或 app-server 意外退出时不再显示为成功，运行中事件会标记失败，同时保留已生成的部分结果并提供原线程刷新恢复入口。
- 定时任务变更必须经过当前用户显式审批；后台自动化和共享托管不能静默创建、修改、删除或运行计划任务。原生文件写入失败时回滚本地状态，避免两边分叉。
- 定时任务在未登录、工作区缺失、Skill 停用或 Runtime 失败时记录错误并推进当日触发游标，避免每分钟重复执行同一失败任务；Heartbeat 会按官方 `target_thread_id` 格式恢复目标会话。
- 修复 Windows 开机启动项不能刷新、下载记录与会话内本地路径无法安全打开、图片结果无法点击查看，以及项目刷新时计数短暂归零等问题。
- 修复快速连续切换任务时旧请求抢回当前会话、房间管家恢复耗时过长或未滚动到底部、活动过程不断累积展开，以及输入区出现多余焦点外框等交互问题。
- 工作区配置不再接受或覆盖已移除的 AI Provider 配置；ADO 端点变化仍会安全解绑旧 PAT。
- 删除仅覆盖旧管家运行时的过期回归用例，改由 Codex 原生工作区、宿主输入、审批、插件和已安排任务的真实 UI 用例覆盖。

### 发布

- 候选版本继续交付 Windows x64、macOS universal 与 Linux x64；公开发布仍需通过受保护工作流的构建、签名、产物、SHA256、Latest 与来源一致性校验。

## v0.36.5 - 2026-08-08

### 新增

- 管家工作台接入 Codex 原生 Skills 与 Plugin 市场：离线时保留内置和本地 Plugin，联网后恢复在线目录，并支持查看、复制定制与启停。
- 补齐 Codex app-server、Goal、共享 Agent 和 Azure DevOps 状态写入的真实生命周期与安全回归覆盖。
- 重做首次引导，用“可靠捕获—理清下一步—放进可信位置—按需出现”的流程说明 GTD 与注意力管理理念，再进入团队或个人配置。
- 管家新增持续维护的个人 Memory，把用户画像、偏好与工作习惯作为轻量上下文装载到后续任务中。

### 改进

- 管家纸面、完整对话、房间浮层和在办状态统一投影，动作审批、重试和结果不确定状态保持可见且可恢复。
- Windows 桌面端补齐业务 MCP、Codex 运行时和集成认证边界，减少跨进程恢复时的重复执行风险。
- 保留确定性的工作台界面，将 AI 查询、调整计划、安排任务和消息追溯统一交给 Skills 执行，避免前端重复实现业务工具。
- 委托与定时任务补齐直接触发入口，并把 Codex 运行中的用户输入与审批请求回传到任务卡片继续处理。
- “新建定时任务”在定时任务工作面直接打开创建表单，只展示无需补充房间等范围参数即可运行的已启用 Skill。

### 修复

- 中文姓名与拼音联系人搜索不再只覆盖首批 100 人；客户端会在安全上限内分页补齐并短期缓存目录，目录不完整时明确提示。
- 私聊会话头部头像同步显示在线、离开、忙碌或离线状态，多人直聊与群聊仍保持群组语义。
- 桌面开发环境固定使用独立的 IPv4 回环端口，并在端口冲突时直接失败，避免本机其他应用被误当成 RocketX 打开。

### 工程

- 新增 Codex 0.144.4 协议一致性、跨进程恢复、Skill 市场离线/在线切换及桌面回归门禁。
- 更新 PDF.js、Fastify 路由与构建链传递依赖，消除候选版本依赖审计中的已知高危漏洞。
- 管家禁用 Codex 原生 Memory 与旧版 `load_skill` 回退，长期记忆只经过 RocketX 可确认、可撤销、按账号和工作范围隔离的 Memory。
- Azure DevOps 使用 HTTP 传递 Windows 凭据或 PAT 时必须显式允许受信任内网认证，否则在凭据同步前直接拒绝。
- Azure DevOps 集成认证只允许访问工作台配置的 collection，并固定使用 Windows 系统 PowerShell，避免把凭据交给越界地址或 `PATH` 中的同名程序。
- 校准并验证管家工作面的 Linux Chromium 视觉基线，恢复候选分支的跨平台 UI 门禁。

### 发布

- 本版本候选目标继续恢复 Windows、macOS 和 Linux 三平台交付；正式公开前仍需通过受保护工作流的构建、签名、产物、SHA256 和 Latest 校验。

## v0.36.4 - 2026-07-30

### 修复

- 允许桌面端通过 Tauri `asset:` 协议读取已导入的个人贴纸，修复预览正常但发送时被 CSP 拦截并误报网络失败的问题。（#273）
- 贴纸卡片统一为纯图片布局，不再显示可能溢出的文件名式标题，同时保留悬停标题、无障碍标签和搜索能力。（#274）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.36.3 - 2026-07-30

### 改进

- 本人头像卡片新增“编辑资料与状态”入口，可直接进入账号设置；切换在线、离开、忙碌或隐身后会同步服务器中的本人资料，并在导航头像和个人卡片中立即显示最新状态。（#271）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.36.2 - 2026-07-30

### 修复

- 补充桌面端个人贴纸库的 Tauri 文件系统写入权限，修复导入图片、导入目录及收藏贴纸时因 `$APPDATA/sticker-library/**` 未纳入能力范围而报 `forbidden path` 的问题。（#269）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.36.1 - 2026-07-30

### 修复

- 修复 Windows 桌面端停留在当前会话但窗口失焦时，新消息被立即标为已读、导致任务栏只闪烁却不显示未读数字角标的问题；重新聚焦窗口后才标记当前会话已读并清除角标。（#267）

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.36.0 - 2026-07-29

### 新增

- 设置中新增高性能模式；下次启动时会在内核初始化前关闭 Butler、Codex、共享 Agent、例行任务、OCR、运行时探测和相关轮询，隐藏 AI 专属入口并减少非必要动效，同时保留登录、会话、消息、搜索、上传和加载进度反馈。（#264）
- 主消息贴纸面板新增按服务器与账号隔离的本机个人贴纸库，支持导入图片、导入普通图片目录、导入 `qq-chat-exporter` 的 `pack_info.json + stickers/` 目录，以及从收到的图片消息收藏后继续复用现有上传确认流程。（#265）

### 工程

- 个人贴纸按 SHA-256 去重并限制条数与总字节；跨平台目录统一走 Tauri 路径 API，写入或元数据持久化失败时回滚本次新增文件。
- 首版个人贴纸库拒绝 SVG 与不明确的附件链接，不捆绑或重新分发第三方 QQ 贴纸资源。
- 高性能模式保留标准模式为默认值，并新增启动顺序、后台副作用、普通聊天流程和 UI 入口回归。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.35.0 - 2026-07-29

### 新增

- 主消息输入区新增独立贴纸选择器，支持分组、搜索、最近使用、按需加载和 PNG/WebP/GIF 清单；首批内置 Twemoji 贴纸采用 CC BY 4.0，并继续复用现有上传确认流程。（#250）
- 「了解你」可在用户明确选择后读取当前连接和最近 14 天、最多 20 段 Codex 会话摘要，再由 Codex 生成带来源与证据的画像候选；候选仍需逐项确认，且不会自动写入长期记忆。Claude 暂无安全直读能力时会明确提示改用摘要导入。（#262）

### 修复

- 修复房间管家以 `📌` 开头的回答绕过 Markdown 渲染，导致粗体、正文链接和来源角标同时失效的问题。（#261）

### 工程

- 贴纸清单和资源固定为同源加载，损坏包、损坏条目和远程资源会被独立跳过；完整许可证随 Web 资源分发。
- 会话分类真实数据门禁兼容 Rocket.Chat 的 self-DM，同时继续验证普通单聊和多人直聊的成员边界。

### 发布

- 本版本继续通过受保护工作流交付 Windows x64、macOS universal 与 Linux x64 安装包、更新签名、插件包和 SHA256 校验文件。

## v0.34.5 - 2026-07-29

### 新增

- 「了解你」新增初始化入口，可把当前账号资料以及用户主动导入的 Codex、Claude、Azure DevOps 等背景资料整理为逐项确认、可撤销的画像候选。

### 改进

- 管家对话回归“先交流、再转为成果”：长回答始终保留完整正文，用户需要时再显式转入成果工作面继续。
- 房间管家支持拉到更宽并记住宽度；Markdown 段落与列表留出清晰间距，新输出在跟随状态下自动滚动到最新。
- 晨报里的工作项改为“编号、标题、真实链接”一起展示，并优先给出判断、处理顺序和风险，不再堆砌状态清单。
- 构建列表新增关联 PR 列、链接和按 PR 编号检索，同一 PR 的多次构建现在可以直接归组识别。

### 修复

- 修复一对一私聊仍显示无效提及入口、输入 `@` 打开成员补全并触发全局用户搜索的问题；群聊提及与邀请流程保持不变。
- 修复桌面管家调用 Azure DevOps Server CLI 时 PowerShell 运行时解析不稳、失败信息不清楚的问题。
- 修复 Azure DevOps PowerShell 回归测试在 Linux 和 macOS 上错误导入 Windows 专用辅助函数的问题。
- 移除管家头像选中后的重复勾选图标，继续使用边框和无障碍状态表达当前选择。

### 发布

- 恢复 Windows、macOS 和 Linux 三平台交付：由 GitHub Actions 服务器重新构建并发布 Windows x64、macOS universal 与 Linux x64 全套安装包、更新签名、插件包和 SHA256 校验文件。

## v0.34.2 - 2026-07-29

### 新增

- 新增「我的管家」专属档案页，可设置名称、头像、关系与相处方式，并集中查看透明档案、记忆和技能。
- 新增管家学习扩展：持续整理用户档案、分析工作节奏、发现重复操作，并把可复用的改进建议沉淀为小技能。
- 完整对话新增独立历史栏、自动标题和移动端切换器；房间问答按房间形成独立会话，AI 托管交流也能在同一历史栏只读回看。
- 内置技能改为卡片式管理，可查看说明、启用或停用；技能详情和例行照看继续使用同一套运行状态。

### 改进

- 统一管家各页面的字体层级、颜色、间距、卡片、按钮和深色主题，减少局部页面与 RocketX 主界面的视觉割裂。
- 房间引用改为正文角标与默认折叠的来源列表，每条事实分别对应自己的来源，不再把 1–8 个引用堆在回答末尾。
- 管家页面改用明确的人话动作词，移除「接住」等内部术语；导航、任务、例行照看、对话和管家档案的层级更清楚。

### 修复

- 修复进入房间管家或开启 AI 托管后，一级管家页面被错误切到上一个房间的问题；普通会话和房间会话现在互不覆盖。
- 修复 AI 托管记录未出现在管家对话历史的问题；记录直接读取 Rocket.Chat 原文，不复制、不产生第二份过期历史。
- 修复快速切换房间、账号或服务器时旧异步结果可能反写当前会话的问题，并允许托管历史恢复失败后再次尝试。
- 修复桌面窗口正文区域被误当成标题栏拖动的问题，以及多来源引用、会话预览和技能状态在真实交互中的若干显示错误。

### 工程

- 新增管家档案、学习扩展、工作区、技能管理、引用、会话隔离与 AI 托管投影的回归和 Playwright 覆盖。
- 管家运行时继续保持小内核：Rocket.Chat 是托管消息真源，`useButler` 负责管家会话状态，学习、档案和技能由扩展注册。
- 修复三平台收尾门禁把插件打包临时目录误判为 Release 资产的问题，同时继续拒绝任何未列入合同的多余文件。

### 发布

- 正式恢复 Windows、macOS 和 Linux 三平台交付：Windows 提供 NSIS slim、MSI 与 full 安装包，macOS 提供 universal DMG，Linux 提供 AppImage、DEB 与 RPM。
- 三个平台继续共用 Tauri updater 签名与完整 `latest.json`；Windows 自动更新固定选择 slim NSIS，full 只增加 OCR 资源且不包含 `codex.exe`。
- `v0.34.2` 恢复为 GitHub Latest，取代此前保留的 `v0.28.0` 跨平台更新基线。

## v0.34.1 - 2026-07-29

### 发布

- 此标签已由服务器完成三平台构建，但收尾门禁误把插件打包临时目录当成 Release 资产，因此从未公开；修复后的正式三平台交付由 `v0.34.2` 取代。

## v0.34.0 - 2026-07-29

### 发布

- 此标签对应已取消的 Windows-only 发布候选，从未公开；正式三平台交付由 `v0.34.2` 取代。

## v0.33.4 - 2026-07-28

### 修复

- 修复已存在兼容版管家数据库时 RocketX 启动即闪退的问题；升级后会保留原有待办和管家运行记录，不需要删除或重建数据库。
- 管家数据库仍拒绝未知的未来版本，避免用旧程序误写不兼容的数据结构。

### 工程

- 新增数据库版本 2 的启动与待办读写回归，以及版本 3 的拒绝回归。

### 发布

- 本次版本继续只发布 Windows x64 的 NSIS slim 与 full 两个安装包；full 只增加 OCR 资源，不包含 `codex.exe`。
- `v0.33.4` 不标记为 Latest；发布流程继续确认 `v0.28.0` 保持跨平台 Latest。

## v0.33.3 - 2026-07-27

### 改进

- 管家纸上的临时问答现在会在离开页面后保留，并按日期纸与 Butler 会话隔离；切到历史日期不会把今天的问答带过去。
- 临时问答失败会原位说明原因并提供小型“再试一次”按钮；重试不再算作新一轮，避免网络失败意外触发完整对话。
- 房间管家保持轻量浮层形态，支持鼠标与键盘调宽；连续多轮、关闭重开和进入完整对话都保留当前房间上下文。

### 修复

- 修复后续完整对话可能覆盖纸面原问题错误状态的问题；错误、重试和回答现在始终属于发起它的那一轮。
- 修复房间管家全屏时恢复流程把当前房间覆盖成普通管家入口的问题；完整对话页会明确显示当前工作面。
- 补齐例行事务开关和房间选择刷新持久化，以及 Desktop Todo 增删改查、逾期、补丁语义和旧 JSON 幂等迁移验证。

### 工程

- 发布门禁通过 220 条纯测试、763 条回归、67 条 UI、60 条桌面 Rust、13 条局域网插件 Rust 与 53 条真实 Rocket.Chat smoke。
- Butler 动态工具、原生 Skill、Azure DevOps Server 托管适配器和 Codex app-server 真实 turn 探针全部通过。

### 发布

- 本次版本继续只发布 Windows x64 的 NSIS slim 与 full 两个安装包；full 只增加 OCR 资源，不包含 `codex.exe`。
- `v0.33.3` 不标记为 Latest；发布流程继续确认 `v0.28.0` 保持跨平台 Latest。

## v0.33.2 - 2026-07-27

### 修复

- 修复房间管家从浮层全屏进入完整对话时丢失当前房间上下文的问题；现在会先把当前房间写回管家上下文，再打开同一段完整对话。
- 补充房间管家全屏上下文回归，确保未先发言时也能直接进入带房间来源的完整对话页。

### 发布

- 本次版本继续采用 Windows-only 发布模式（NSIS 双包：slim + full），继续维持 `v0.28.0` 作为跨平台 Latest 标识。

## v0.33.1 - 2026-07-27

### 改进

- 管家完整页和房间浮层重构：保留“今日纸面”单页结构，加入“消息与提醒”版块，优化到办事项折叠/快速处理流程，并明确把临时问答作为会话层内可回看内容。
- 房间浮层改为“当前房间源化”展示，不再混入其他房间内容；全屏进入完整对话后仍保持同一会话状态，返回纸面可继续读写上下文。
- 新增提醒与消息事件回流入口（@我提醒）在纸面可直达对应房间，失败时可一键重试并保留已有结果。

### 修复

- 修复历史上“未显示待办导致纸面误判为空”的错误：当有未完成待办时，纸面不再被错误提示为空。
- 修复管家完整页/房间浮层“一直 loading”卡住状态：运行时/错误/空态分离展示，运行失败不阻塞上下文渲染。
- 修复会话切换时的历史丢失与混淆：对会话管理、房间来源过滤、完整对话与任务区共享状态做了回归收敛。

### 发布

- 本次版本继续采用 Windows-only 发布模式（NSIS 双包：slim + full），继续维持 `v0.28.0` 作为跨平台 Latest 标识。

## v0.33.0 - 2026-07-27

### 改进

- 管家完整页收口为一张“今天的纸”：`等你点头 / 在办 / 今天` 继续做主线，完整对话与管家管理改为同页折叠展开，收起时不重置会话或输入草稿。
- 房间里的管家改为消息区右下角唤起的浮层，只保留当前房间相关的在办事项和最近一次问答，不再长期挤占会话布局。
- 完整对话改为左右分居的双侧气泡，今天事项与在办默认收起，首屏先让用户看清楚今天真正要处理的事。
- Windows 安装包改为依赖系统 Codex；默认安装不再为可选重资源付费，full 安装包也不再额外捆绑 `codex.exe`。

### 工程

- 新增管家日期纸、房间浮层、折叠运行项、会话历史快照、房间来源过滤和能力库装载语义回归，继续把管家状态投影收敛到同一套运行时数据上。
- 发布校验放宽为“标签提交在 `main` 历史上即可公开”，不再要求发布时标签必须等于最新 `main` 头提交。

### 发布

- 桌面 Release 只提供 Windows x64 的瘦版 NSIS、full NSIS 两个安装包，以及 Updater 元数据、签名、插件包和 SHA256 校验；本版不发布 macOS 或 Linux 安装包。
- `v0.33.0` 公开后仍不标记为 Latest，发布工作流会重新确认 `v0.28.0` 继续作为跨平台 Latest。

## v0.32.0 - 2026-07-26

### 改进

- 「AI 提取为待办 / 工作项」改由 Codex 完成，装好客户端就能用，不再需要单独配置 AI 服务密钥；提取过程中会显示进度，完成或失败都有明确回应（#229）。
- 界面上 12px 的小字收回到角标、徽章和键帽，成句的文字统一提到 13px 起步，层次改由颜色区分——1080p 上的中文小字更清楚。
- 管家里的「转到 Codex」改名为「在 Codex App 打开」，并说明需要你按回车发出：它只把内容填进 Codex App，不会自动开跑。想让任务自己跑完，用管家的「派活」（#201）。

### 修复

- 修复使用 OCR 后内存占用持续升高且不再回落的问题：现在会挡住超大图片、把过大的图缩小后再识别、调低识别批大小，并在空闲五分钟后释放识别引擎（#235）。
- 修复别人在话题里回复并勾选「同时发送到频道」时，那条消息在主消息流里不显示的问题——此前只能在「提及我的」里看到它（#232）。
- 修复从官方 Rocket.Chat 客户端收到「图片 + 文字」时只显示图片、说明文字丢失的问题（#189）。
- 修复群里有讨论组时未读消息一直清不掉的问题：打开群后紧接着点进讨论，会让群的已读请求被取消且不再补发；另外托盘和任务栏此前会为已隐藏的会话一直亮着红标，而那个会话在列表里根本找不到（#134）。
- 修复自动留存的附件被反复重新下载的问题：因容量上限或留存期到期而清理掉的文件，现在不会再被自动下载回来，需要时仍可手动获取（#217）。
- 修复 AI 相关请求失败时被误报成「没有权限执行此操作」的问题——那是 Rocket.Chat 的权限提示，用在这里会把排查方向带偏（#229）。

### 工程

- 回归从 709 条增加到 732 条，新增未读口径、附件清理墓碑、字号档位、话题回显和附件说明渲染等回归。
- 未读提醒的计算口径收敛到一处，此前标题栏、任务栏、托盘、侧边栏和工作台各算各的。
- 修复本地运行全量回归时两条与改动无关的失败（Git Bash 的 tar 无法处理盘符路径），以及界面文案调整后未同步的 UI 冒烟断言。

### 发布

- 桌面 Release 继续只提供 Windows x64 的 MSI、NSIS、Updater 元数据、签名、插件包和 SHA256 校验；本版不发布 macOS 或 Linux 安装包。
- `v0.32.0` 公开后仍不标记为 Latest，发布工作流会重新确认 `v0.28.0` 继续作为跨平台 Latest。

## v0.31.1 - 2026-07-24

### 修复

- 管家完整页和房间侧栏现在都支持直接粘贴剪贴板图片，并继续复用已有的格式、数量、大小校验与预览发送链路（#225）。
- API 管家现在能从技能索引加载 `azure-devops-server`，并按 RocketX 托管的只读 CLI 契约查询 Azure DevOps Server，不再错误报告只有晨报、晚间回顾和周报技能可用（#226）。

### 工程

- 新增完整管家页、房间侧栏的真实浏览器图片粘贴回归，以及 API 管家托管 Skill 索引和加载契约回归。

### 发布

- 桌面 Release 继续只提供 Windows x64 的 MSI、NSIS、Updater 元数据、签名、插件包和 SHA256 校验；本版不发布 macOS 或 Linux 安装包。
- `v0.31.1` 公开后仍不标记为 Latest，发布工作流会重新确认 `v0.28.0` 继续作为跨平台 Latest。

## v0.31.0 - 2026-07-24

### 新增

- RocketX 现在把 Azure DevOps Server 能力作为标准 Codex Skill 随桌面端交付，并通过单一受控的只读宿主适配器复用仓库、工作项、构建、测试、发布、Wiki 与搜索能力；原有 `ado-bridge` 收敛为 Service Hooks 通知入口。

### 改进

- “我的工作项”默认隐藏明确处于搁置状态的条目，并记住用户选择的筛选；即使当前结果暂时没有已保存的精确状态，也不会静默回退（#213）。
- 聊天消息支持安全渲染行内和块级公式，同时保留现有代码、链接、表情与可访问 MathML 输出（#218）。

### 修复

- 修复 Rocket.Chat 过期附件清理更新被误判为新消息并触发提醒的问题（#212）。
- 修复手动清除某房间的本地附件后，历史刷新或重连又自动下载相同文件的问题（#217）。
- 修复设置群主、管理员或负责人时，把执行者姓名误显示成角色名称的问题（#220）。
- 修复 Windows-only Release 公开后 GitHub Latest 可能漂移到不完整跨平台更新清单的问题。

### 工程

- 新增 Azure DevOps Server Skill/宿主边界、工作项筛选、公式渲染、附件清理、角色消息和发布 Latest 策略回归，并稳定 UI 异步断言时序。

### 发布

- 桌面 Release 继续只提供 Windows x64 的 MSI、NSIS、Updater 元数据、签名、插件包和 SHA256 校验；本版不发布 macOS 或 Linux 安装包。
- `v0.31.0` 公开后仍不标记为 Latest，发布工作流会重新确认 `v0.28.0` 继续作为跨平台 Latest。

## v0.30.0 - 2026-07-23

### 新增

- 管家完整页和房间侧栏现在都能选择、预览、移除并发送图片；API Provider 与 Codex 会收到真实多模态图片输入，而不是只看到附件占位文本（#198）。
- 通知聚合改为默认关闭的“禅模式”，用户可以在设置中主动开启；已有明确启用配置继续保留（#208）。

### 改进

- 下载历史现在保留原始服务器、房间和消息来源，用户可以从下载页追溯文件来自哪段会话（#191）。
- 管家遇到界面语言偶发不合规时会自动重试当前回合，不再让整轮任务直接失败（#184）。

### 修复

- 修复桌面端已经下载成功的文件可能被打开权限规则拒绝的问题（#183）。
- 修复取消文件拖拽后遮罩仍永久停留、阻挡后续操作的问题（#194）。
- 修复给窗口底部消息添加表情时，表情选择面板被视口下边缘截短的问题（#207）。

### 工程

- 新增管家双入口图片交互、多 Provider 图片映射、下载来源、拖拽取消、语言重试、禅模式持久化与底部表情面板的自动化回归覆盖。

### 发布

- 桌面 Release 继续只提供 Windows x64 的 MSI、NSIS、Updater 元数据、签名、插件包和 SHA256 校验；本版不发布 macOS 或 Linux 安装包。
- `v0.30.0` 公开后仍不标记为 Latest，`v0.28.0` 继续作为跨平台 Latest，避免现有 macOS/Linux 客户端读取不完整的更新清单。

## v0.29.1 - 2026-07-23

### 新增

- 管家为“找文件、比较 PR、提取承诺、逾期工作项跟进草稿、构建失败关联、周报例行任务、跨重启续跑”七类任务建立结构化 task state；每项任务明确记录能力预检、来源新鲜度、禁止动作和恢复合同（#168、#173）。
- API 与 Codex 现在共享同一套管家 session/engine 生命周期；切换运行模式时会桥接尚未看到的对话，恢复失败时也会把可见 transcript 交给新线程继续（#174）。
- 管家长期记忆收敛为带 `server/account[/project/room]` 作用域的 alias、preference 与 commitment；支持显式召回、撤销、恢复和经批准的旧记忆导入（#176）。
- Today、主动简报、@我 watcher 和例行事务接入同一 workflow runtime，共享任务状态、来源、审批、checkpoint、暂停、失败重试和跨重启恢复（#177）。

### 改进

- “比较这两个 PR”等指代不完整的请求会在进入 API 或 Codex 大脑前只询问缺失的最少信息；用户补充后沿用同一任务，不再猜测对象。
- 工具返回的消息、工作项、PR 和构建来源会同步写入当前任务；完成、停止和失败分别保留可恢复状态，并随独立管家会话跨重启恢复（#173）。
- 所有管家写工具统一执行 typed 参数校验、能力预检和可见审批；首次调用只生成 checkpoint，明确确认后才执行，失败不会被误记为成功（#175）。
- 主动简报最多保留三条值得立即处理的事项，并同时说明原因与建议动作；计划任务在登录前不会误记为已经执行，暂停 Codex 主动任务会真实中断当前回合（#177）。

### 安全与隐私

- 长期记忆不再隐式注入系统提示；召回改为显式工具，写入、撤销、恢复和旧数据导入均需要审批，遗留 v1 记忆默认隔离（#176）。
- 写操作审计只记录 operation、工具、能力、幂等键和状态，不记录参数正文或预览内容；API 与 Codex 不能绕过同一审批边界（#175）。

### 工程

- 保留现有 Provider 与 Codex adapter、Today 结果和 routine/event card 读模型，不新增第二套导航或状态机；主动 workflow session 对人工会话选择器保持隐藏（#174、#177）。
- 新增任务编译、双运行模式切换、typed tool runtime、作用域记忆、主动 workflow、跨账号并发、审批投影与真实 Codex 中断回归（#173–#177）。

### 发布

- 桌面 Release 在当前稳定化阶段仅提供 Windows x64 的 MSI 与 NSIS 安装包、对应 Updater 元数据和签名；macOS 与 Linux 官方安装包延后到平台验证稳定后恢复。
- Windows-only Release 采用非 Latest 发布策略，Windows 用户在公开后从 Release 页面手动下载；`v0.28.0` 暂时保留为跨平台 Latest，避免现有 macOS/Linux 客户端读取缺少平台条目的更新清单。

## v0.29.0 - 2026-07-23

### 发布

- 此受保护标签完成过三平台草稿构建，但在公开前因发布范围收敛而中止；标签保留且没有公开 Release，正式交付顺延为 Windows-only 的 v0.29.1。

## v0.28.0 - 2026-07-23

### 新增

- 管家现在支持在同一服务器账号下创建、切换和重命名多个独立会话；每个会话分别保存 transcript、模型历史、最近活动时间与 Codex 恢复点，并可在重启后继续（#172）。

### 改进

- 移除管家固定三天未活动就截断上下文的 TTL；历史会话不再因时间经过而退化为只读回看。
- 管家完整页与房间 AI 侧栏共用同一个会话选择器，当前活动会话在两个入口保持一致。

### 工程

- 旧版 `builtin:butler` 单会话记录会无损迁入默认会话，并继续镜像当前活动会话供旧版本回滚读取；新增服务器、账号、并发 hydrate 和 API/Codex 在途回合隔离回归（#172）。

## v0.27.0 - 2026-07-22

### 新增

- 桌面端可按需自动留存已查看消息中的附件到本机：功能默认关闭，可配置单文件上限、账号总配额和保留天数；设置页按房间展示占用并只删除本地副本，不改动 Rocket.Chat 服务器原文件（#152）。
- 下载页新增成功下载历史，可直接打开文件或定位所在目录；清除历史只移除本地记录，不删除已下载文件（#169）。

### 改进

- 图片文字识别默认改用随安装包提供的 PP-OCRv5 与 ONNX Runtime，Windows、macOS 和 Linux 均可完全离线识别；Windows 系统 OCR 仅作为本地降级路径，图片不会静默上传到云端（#163）。
- 图片预览继续支持在原图上拖选和复制识别文字，并明确显示实际使用的本地识别后端。

### 工程

- 为管家 M12 重构建立可执行的 P0 架构基线、任务证据回归和 P1–P6 子 Issue；本版不把后续会话、上下文、引擎、工具、记忆与主动轮次实现误报为已完成（#168、#172–#177）。
- 新增附件留存、下载历史、中文 OCR 真实夹具、离线缓存、三平台资源打包和完整桌面交互回归。

## v0.26.1 - 2026-07-22

### 修复

- 修复桌面端下载大文件时界面长时间无响应的问题：附件现在从 Rocket.Chat 响应流直接分块写入本地文件，不再在 WebView 中完整缓冲后通过单次 IPC 传输（#164）。

### 工程

- 保留原有文件认证、同源跳转和跨源凭据剥离规则，并新增未缓冲下载响应回归。

## v0.26.0 - 2026-07-22

### 新增

- Windows 桌面端图片预览新增完全本地的系统 OCR：识别结果直接覆盖在原图上，可像普通文字一样选择，并可一键复制全文；图片不会发送到云端，也不额外捆绑模型（#153）。
- 团队工作区配置可直接内联 Azure DevOps 工作项模板，同时继续兼容原有模板 URL，团队可以用单个 `rcx.workspace.json` 完成首次配置（#154）。

### 修复

- 修复非宿主打开含历史 `@ai` 消息的会话时，旧指令被再次执行并误报“当前 Agent 会话仅宿主可指挥”的问题；实时新增、编辑和发送确认仍按原规则处理（#158）。

### 工程

- 新增 Windows 系统 OCR 真实图片夹具、坐标归一化与文本间距回归、浏览器文字选择交互，以及首次历史加载不重放 Agent 指令的回归覆盖。

## v0.25.16 - 2026-07-22

### 修复

- 修复输入文字后选择、粘贴或拖入图片/文件时只发送附件、丢失文字说明的问题；正文现在与首个文件作为同一条消息发送，多文件不会重复正文，失败时保留输入（#155）。

### 工程

- 新增上传正文单元回归、Playwright 图文确认交互和真实 Rocket.Chat `rooms.mediaConfirm` 冒烟验证。

## v0.25.15 - 2026-07-22

### 工程

- npm 发布重跑时会在跳过已发布 SDK 前重新生成构建产物，确保全新 runner 仍能继续编译并发布 CLI。
- npm 包发布后最多等待 60 秒，直到版本与 `gitHead` 都能从 Registry 查询到，避免传播延迟把已成功的发布误报为失败。

## v0.25.14 - 2026-07-22

### 变更

- 桌面端首次启动改为团队优先引导：先说明 RocketX 的协作理念，再从团队提供的配置 URL 或本地文件一次设置 Rocket.Chat、Azure DevOps、AI、模板与更新源；个人模式仍可直接使用。
- 团队配置在应用运行期间每 24 小时自动检查一次，有变化时只提醒并展示逐字段预览，不会静默覆盖成员自己的配置。

### 修复

- 修复桌面端重启后团队配置 URL 未重新授权、同步失败无提示、跟随设置丢失，以及本地文件导入后仍保留旧 URL 的问题。
- 修复团队端点变化时继续沿用旧凭据或会话的问题：ADO 地址变化会解绑 PAT，AI 端点变化会解绑密钥，Rocket.Chat 地址变化会清理旧会话并要求重新登录。
- 内网 HTTP 与共享目录更新统一使用发布签名校验；未签名、签名无效或不在配置目录中的安装包将被拒绝执行。

### 工程

- 新增首次引导、重启同步、端点凭据隔离、Rocket.Chat 会话切换和共享目录签名更新回归；团队配置文档明确当前 Git 支持的是无需登录的 Raw URL，私有仓库可使用受控 HTTP 或本地文件。

## v0.25.13 - 2026-07-21

### 变更

- RocketX 应用 SDK 采用项目可控的公开 npm 身份 `@lusipad/rocketx`；`create-rcx-app` 保持原包名，并自动依赖同版本 SDK。

### 工程

- 发布合同、脚手架导入、开发文档和 clean-room 打包测试统一迁移到新 SDK 身份；npm 可信发布仍独立于桌面/GitHub Release，不向 RocketX 核心引入包管理器逻辑。

## v0.25.12 - 2026-07-21

### 修复

- 修复 Windows 启用内网通官方插件时额外弹出命令行窗口的问题；Native Sidecar 现在使用无控制台窗口方式启动（#144）。

### 工程

- 新增 Windows 进程级回归，由 Sidecar 子进程直接核验 `GetConsoleWindow()` 返回空；协议门禁归一化 Windows CRLF 与生成器 LF，避免无语义漂移误报；GitHub 桌面 Release 与可选的 npm 包发布解耦，补丁版不再被无关 Registry 状态阻塞。

## v0.25.11 - 2026-07-21

### 变更

- 飞鸽 / IPMSG 相关功能完整迁入官方插件的独立 Rust Sidecar；RocketX 核心只保留通用、受限的签名 Native Plugin Runtime，不再包含旧协议命令、2425 socket、GBK 编码、联系人 Store 或兼容频道。
- 标准 IPMSG/飞鸽继续支持发现、消息和普通文件；新增真实 `1@shiyeline` 2425 fixture，原版内网通收缩为发现和文本，不再监听或宣称兼容私有 `9011` 文件协议。
- 过滤侧车在多网卡环境收到的自身广播，设备列表不再把本机重复显示为联系人；旧版内置插件升级时自动迁移到新的 Sidecar 权限并保留启停状态。

### 工程

- Windows 桌面包构建并映射签名 Sidecar 到受限插件资源目录；CI、插件源码包、真实 iframe Bridge 和进程级 2425 启停测试覆盖新的通用 Native Service 边界。

## v0.25.10 - 2026-07-21

### 修复

- 修复桌面发布版的安全策略阻止内置应用 Bridge 与插件脚本执行，导致内网通名称无法读取或保存、发现范围无法加载、设备列表始终停在“尚未读取”的问题。发布版现在可即时应用名称并在重启后保留。

### 工程

- 新增直接读取桌面端生产 CSP 的真实 iframe 交互回归，覆盖名称读取与保存、发现范围应用和设备刷新；发布前使用 Windows release 构建验证名称持久化、设备重新广播及 UDP 9011/2425 监听。

## v0.25.9 - 2026-07-21

### 新增

- 管家会携带当前房间、待办、日程或 ADO 工作面的上下文回答，并在回答下展示可返回原位置的来源；回答可以先生成可编辑的回复、待办、承诺、ADO 工作项或 Codex 交接草案，只有用户确认后才执行，并在工作日志留下提议、取消、成功或失败记录。
- 内网通作为 RocketX 内置应用随桌面端提供，首次仍默认关闭；可设置独立的本机显示名称，保存后立即重新宣告设备，升级时保留已有开关状态。

### 修复

- 修复“转到 Codex”只生成列表可见、实际无法继续执行的孤儿线程；管家和 AI 托管现在通过 Codex App 官方新对话链接带入工作区与完整记录，由用户确认后发送。记录超过系统 URL 上限时会完整复制并打开对应工作区，不会静默截断（#105）。
- 修复内置应用重新加载后 Bridge 不再连接，导致设置无法保存、设备无法发现的问题；同时修正内网通联系人下拉框在深色主题下文字与背景对比不足。

### 工程

- 新增管家来源跳转、动作确认/取消、回复不自动发送、待办与承诺落盘、ADO 表单以及跨工作面共享会话的浏览器交互测试；补充内置应用默认关闭、升级保留状态、禁止卸载和 Bridge 重连回归测试。
- 修复桌面端外链校验测试写死 Windows 路径、导致 macOS 与 Linux 标签构建在 Rust 单元测试阶段失败的问题；测试现在使用运行器自身的临时绝对路径。

## v0.25.8 - 2026-07-21

### 工程

- 此标签的 macOS 与 Linux 桌面构建因跨平台测试夹具错误失败，未生成或公开 Release；修复后顺延为 v0.25.9。

## v0.25.7 - 2026-07-20

### 新增

- 内网通官方插件新增跨网段发现范围配置，支持单个 IPv4、CIDR 和起止范围，合计最多 1024 个目标；同一配置同时向内网通 `9011` 与 IP Messenger `2425` 宣告，留空时继续使用自动广播。

### 工程

- 发现范围在 Rust 宿主内校验并随账号分区持久化，启用中修改会重新启动插件运行时；无效、反向、组播或过大范围会在发包前被拒绝，插件仍默认关闭并可随时禁用或卸载。

## v0.25.6 - 2026-07-20

### 修复

- 修复右键回复在 RocketX 本地看似带引用、但 Rocket.Chat 官方客户端只收到普通消息的问题；界面发送和真实服务冒烟现在复用同一引用格式（#126）。
- 内网通在多网卡 Windows 设备上按各网卡掩码发送定向广播，并每 30 秒重新宣告，避免插件已启用却长期看不到设备；插件仍默认关闭，禁用或卸载后完整停止（#127）。
- 外部 HTTP(S) 链接改由经过协议校验的桌面原生命令交给系统浏览器，失败时给出明确提示；Codex 线程深链也走同一条受限原生路径，失败时继续复制 `codex resume` 兜底（#129、#132）。
- 引用消息携带其它话题 ID 时，优先回到当前房间已存在的 AI 托管会话；中断后恢复不再静默忽略字面量 `@ai`（#130）。
- AI 托管会把 Rocket.Chat 图片下载到会话隔离的临时目录，并作为 Codex `localImage` 输入提交，不再只有附件文件名而无法识图（#133）。
- 管家工具可搜索并读出只有标题、没有来源消息的待办，避免提议入账后再次显示“（无文字内容）”（#119）。

### 工程

- 每个 PR 新增 Windows 桌面端 Rust 门禁；引用回复增加真实右键 UI 路径，外链权限增加防回退检查。本地使用官方签名的 IP Messenger 5.8.3 验证了双向发现、消息确认和文件传输。

## v0.25.5 - 2026-07-20

### 新增

- 内网通作为 RocketX 官方插件随发布包提供，兼容 9011/GBK 与 IP Messenger 2425 协议；插件首次安装默认关闭，启用时才启动监听，禁用或卸载后完整释放端口并清理插件状态。

### 修复

- 修复管家提议入账后，只有标题的待办显示“（无文字内容）”的问题（#119）。
- “转到 Codex”现在创建原生线程后直接打开对应 Codex App 会话；AI 托管面板明确提供“转到 Codex App”入口，打开失败时复制 `codex resume` 命令（#120）。
- 工作台层级工作项按 Epic 橙色、Feature 紫色、User Story/需求蓝色、Task 绿色区分，并保留现有折叠与筛选能力（#121）。
- 修复偏好尚未加载时临时变成 Ctrl+Enter 发送的问题，首次打开即按默认 Enter 发送（#122）。
- 删除消息时始终使用消息自身的房间 ID，请求服务器按原发送者删除并等待成功确认后才更新本地列表（#123）。
- 官方插件身份改由宿主校验内容指纹，同 ID 的第三方包无法冒充内网通插件访问旧协议能力。

## v0.25.4 - 2026-07-20

### 新增

- AI 管家与 AI 托管现在可分别配置 Codex 模型和推理强度：新安装默认使用管家 `medium`、托管 `high`；升级时托管配置只会首次继承既有管家设置，之后两者互不影响。

### 修复

- 修复收起分组栏后底部出现水平滚动条的问题（#114）。
- 修复切换并打开聊天时偶尔沿用上一会话滚动位置、没有定位到最新消息的问题（#115）。
- 修复聊天栏收窄后 Azure DevOps 工作项、PR 与构建卡片被裁切的问题（#116）。
- 待办说明和来源消息中的网址现在可以直接点击打开（#117）。

## v0.25.3 - 2026-07-20

### 新增

- 「转到 Codex」改用与 Codex Companion 相同的原生线程机制，管家对话和群托管对话会直接出现在 Codex App / CLI 会话列表中，并保留完整上下文继续处理。
- 更新源支持 GitHub、内网 HTTP 和共享目录三种模式；设置页可随时检查更新，受限网络环境也能接收版本提醒并打开或启动对应安装包。
- 层级工作项支持 Epic / Feature / 故事三档起点与「拆分开发、测试 Task」开关组合成六种形态，创建前可预览结构并记住默认选择。
- 团队工作区配置支持订阅更新，每天检查服务器地址、更新源和工作项层级默认值的变化，先展示差异再由用户确认应用，不会静默覆盖本地配置。
- 提供可直接复制修改的团队工作区与工作项模板样例，并用回归测试保证样例持续符合当前配置格式。

### 修复

- 修复「转到 Codex」因外部会话导入路径不被识别而失败的问题，并将生成过程显示在所属回答旁，工作项与 PR 编号保持可点击。

## v0.25.2 - 2026-07-19

### 新增

- 管家 v3「对账员」：大脑巡视替代规则警报——拿当前世界状态对承诺台账，差异才开口；简报每轮至多 3 条，每条必带「为什么找你」与建议动作。
- 台账与提议制：「我答应的 / 我在等的」两列台账；新指派、聊天里许下的承诺以提议卡呈现（带房间名与原话），入账/销账一键落库，「先不管」后同一事项永不再提。
- 工作日志：每轮巡视「看了 N 项、压下 M 条」全量可审计，被压条目附理由——管家的沉默有账可查。
- 「少来这种」：静音即时生效且由代码强制（命中项降入日志），静音列表可查看可删除。
- 巡视触发：每日首开、手动「再看一圈」、离开 2 小时后回来、18 点晚间收尾（当天唯一），以及新指派/构建转红时的提前巡视（只触发巡视，不弹通知）。
- 简报一键动作：转任务（防重）、稍后（仅当轮生效）、帮我拟一句（草稿仅可复制或跳会话，绝不代发）。

### 变更

- 三面合一：「今日」与「AI」入口并入唯一「管家」入口；对话在桌面停靠展开，历史完整延续；例行事务管理与投递迁入桌面；旧入口的持久化状态自动迁移。
- 构建状态按流水线归并只看最新一次，工作台队列与相关视图同步生效——被后续成功覆盖的失败不再出现。

### 移除

- 六规则警报引擎与三级提醒（v0.24.6 引入）整体退役，仅保留「承诺到期」的系统通知安全网；仅改标签的工作项变更、已被修复的构建失败不再产生任何提醒。
- 咖啡时间调度器与警报表达层随之移除（表达并入巡视人设）。

## v0.24.7 - 2026-07-19

### 修复

- Butler 按持久化轮询水位识别新的 P1/P2 工作项，避免历史 P1 误报，并让 P2 正确进入咖啡时间。
- 迭代压力仅在唯一活跃 ADO 项目可确定时计算，修正剩余两天和 P2 提醒的人格化文案。
- 接通“我答应给谁 / 我在等谁”的待办创建、编辑与 SQLite 持久化链路，旧双值数据保存后归一化为单一方向。
- 稳定 Butler 主导航、错过咖啡时间、头像代理与会话初态相关的 UI 和实时 smoke 测试。

## v0.24.6 - 2026-07-19

### 新增

- 管家系统（Butler）：六规则引擎 + 三级提醒（即时/咖啡时间/静默），支持承诺到期、逾期、构建失败、待办逾期、@提及超时、新分配任务检测。
- 管家表达层：四维人格轴（详略/深浅/语气/紧迫度）影响提醒标题生成，结构化 AlertContext 避免解析中文标题。
- 咖啡时间调度器：支持多时间点（默认 09:00/19:00），错过的时段打开后自动补触发。
- 管家轮询桥组件（ButlerPollerBridge）：generation token 取消过期轮询，请求序号丢弃陈旧 UI 更新。

### 变更

- 今日页管家视图新增为独立模块（butler-view），位于 today 与 todos 之间。

## v0.23.0 - 2026-07-18

### 新增

- AI 对话本地持久化：对话与模型历史按 服务器+账号 保存，重启后恢复；Codex 大脑经 thread/resume 接续原线程上下文。
- 上下文防腐：「新对话」按钮（AI 页面 + 房间 AI 面板）清空对话并丢弃 Codex 常驻线程；超过 3 天没对话时恢复仅供回看、模型上下文自动从头开始。
- AI 回答可停止：运行中发送按钮变为停止，已生成内容保留、不当错误处理；执行过程可见——每次工具调用记录为步骤（进行中/成功/失败），运行时实时展开，结束后收起可回看。
- 「转到 Codex」：AI 页面对话与群托管对话都可经官方外部 Agent 会话导入器转移进 Codex，在 Codex App / CLI 的会话列表里可见并可继续（app-server 直接创建的线程属于自动化来源，App 列表默认不显示）。托管消息带说话人前缀，导入产物是快照副本。
- 搜索框新增「问 AI」：把输入交给 AI 大脑，用大模型理解语义并调用搜索工具回答。
- AI 设置新增「人设」编辑：自定义聊天 AI（AI 页面、房间面板与晨报）的性格与回答风格，可一键恢复默认；AI 托管的编码代理与安全纪律不受人设影响。

### 变更

- 今日页重设计：AI 区改为「AI 晨报」只放 AI 生成的报告，例行事务管理控件收进折叠区；构建失败/@我超时/新分配等规则提醒摘掉 AI 标签，移到独立「提醒」组（可跳转、可关闭、不计入处理进度）。
- 整体移除 embedding 向量语义搜索（#95）：能力路由不再有「语义搜索」，Provider 配置去掉 embedding 模型字段，搜索框的语义模式删除；「语义搜索」由「问 AI」承担。旧配置里的残留路由键会被自动忽略。

## v0.22.0 - 2026-07-18

### 修复

- 全局快捷键选中联系人后，光标直接进入消息输入框；弹窗关闭时不再从已聚焦的输入框抢走焦点（#87）。
- AI 助手删除本地正则命令解析：所有输入（含快捷提示）一律交给 AI 大脑调用工具查证后回答，「再帮我看看还有哪些需要我处理的 PR」这类问法不再返回「没有符合条件的记录」（#89）。
- 打开 AI 页面默认停在最新对话；执行间消息流与托管面板「本地过程」同样贴底跟随，滚上去阅读历史时不打扰（#90）。
- 回复时发送图片/文件（含桌面端拖拽本地文件）不再丢失引用缩进；发送确认弹窗会标明「将作为回复发送」。挂着引用时不走局域网直传，保证引用完整（#91）。
- 复制图片消息写入真实位图，粘贴到微信、画图等应用得到的是图片而不是 `![image.png](/file-upload/…)` 链接文本；环境不支持时回退文本复制（#92）。
- 新版 Codex CLI 下 AI 大脑与 AI 托管不再报「Codex app-server 已退出（2）」：`app-server --stdio` 与 `codex exec` 的可选参数按当前 CLI 的 `--help` 探测后再传，跨版本可用；`--sandbox read-only` 等安全参数不降级。

### 变更

- AI 设置重新分组：「AI 运行方式」提为页面顶部的基础设置；高级设置按保存方式分为「模型 Provider / 按能力路由」（由保存按钮统一保存，按钮标明作用范围）与「外部集成」（反向 MCP、共享 Agent 身份，各自即时生效）。
- RocketX 创建的 Codex 线程统一命名——「RocketX 托管 · 工作项/房间名」「RocketX 执行间 · 目录名」「RocketX AI 大脑」，在 `codex resume` 与 Codex App 的会话列表里可辨认；托管面板新增一键复制 `codex resume <线程>` 入口。

## v0.21.1 - 2026-07-18

### 修复与变更

- 修复桌面端误报「无法读取 Codex CLI 版本」（#86）：
  - Windows 上解析出的 codex.cmd / codex.exe 路径不再携带 `\\?\` 扩展前缀——该前缀会让 Node 无法加载 npm 包装的 codex.js 入口，导致 `codex --version` 非零退出；app-server 的工作目录同样改用常规主机路径。
  - 版本探测放宽解析：兼容包装脚本追加的提示行、打到 stderr 的版本信息与 `codex 0.x.y` / `v0.x.y` 等格式；退出码非零但输出里有明确的 `codex-cli` 版本行时不再直接判失败，可用性仍由 app-server 与登录探测把关。
  - 读取失败时错误信息带上退出码与 stdout / stderr 摘要，便于定位环境问题。

## v0.21.0 - 2026-07-18

### 新增

- 工作台自定义查询结果支持「列表 / 看板 / WBS」三种视图，按查询记忆选择。数据源就是 ADO 上已维护的查询：查询定义看什么，视图只负责怎么看（#82、#83）。
  - 看板：列 = 结果里真实出现的状态，按 新建→进行中→已解决→完成 归类排序，中英文状态都认；逾期卡片排最前。卡片可拖到别的列改状态，确认后写入 ADO，是否合法流转由服务端裁决。
  - WBS：按父子关系组树，父节点显示子树进度（完成数/总数），并标注规则化风险信号——逾期、停滞（超 7 天无更新）、未指派；顶部有整体进度与风险汇总。
- 设置页新增「工作区」分区：从 URL（含 Git raw 地址）或本地文件导入 rcx.workspace.json，一次配好 Rocket.Chat 地址、ADO 连接、AI Provider 和工作项模板地址（#67）。配置提供默认值：本地空值默认写入、与配置一致跳过、用户自己改过的字段默认保留（可勾选强制覆盖）。
- 待办支持手动新建，不再要求从聊天消息标记；手动待办以「要做什么」为正文，列表、快搜、AI 助手、今日、工作台等入口同步适配（#64）。

### 修复与变更

- 讨论加入在 `rooms.join` 返回 405（部分反代/网关对不支持端点的响应）时也回退 DDP `joinRoom`，不再把 405 直接抛给用户（#62）。
- 修复中文输入法激活时应用内快捷键失效：IME 把 Ctrl+Shift+F 这类组合键报成 `e.key='Process'`，现按物理键位兜底识别，非 QWERTY 布局不受影响（#63）。
- 一键创建工作项组不再包含 Epic/Initiative 顶层，自动层级从 Feature 层起步；Task 仍拆【开发】/【测试】（#65）。
- 跨会话转发带附件的消息时，受保护文件下载后重传到目标会话：单文件消息文字作为文件说明、结果仍是一条消息；重传前校验服务器上传上限，单个文件失败退回原「请在原会话查看」提示。合并转发保持原提示行为（#69）。

### 安全

- 工作区配置文件按不可信输入处理：非 http(s) 地址、URL 内嵌用户名密码、携带 key/pat/token 字段的一律拒绝导入；PAT 与 AI 密钥只存本地，永不被导入改动。
- 看板拖拽改状态先弹确认再写入，只更新 System.State 一个字段。

## v0.20.1 - 2026-07-17

### 变更

- Codex 成为默认聊天与本地工作入口：独立入口和共享话题 Agent 都直接在用户选择的本地目录启动 `codex app-server`，不再要求安装、构建或运行 Agent Runner Docker 镜像。
- AI 助手的明确搜索、查询和工作项草案指令继续本地解析；模糊自然语言改用带 JSON Schema 的 `codex exec` 做白名单意图路由，DeepSeek 降为总结、晨报和文本能力的可选 Provider。
- 共享 Agent 默认复用 Codex 入口已配置的工作目录；临时附件通过额外运行时根提供，工作区写入仍受 Codex 原生 sandbox 与 RocketX 审批限制。
- 删除 Agent Runner Dockerfile、安装设置、镜像 smoke 和每次 PR 重建镜像的 CI 步骤；Rocket.Chat、MongoDB 与 RocketX Web 的可选自部署 Compose 保持不变。

### 安全与兼容

- 本地目录现在是真实的 Codex 工作目录，不再映射为容器内 `/workspace`。用户应只选择允许 Codex 读取的目录；网络默认关闭，写入模式只授权当前工作区。
- Codex app-server 改为校验 CLI 与握手版本一致，并对 RocketX 实际使用的方法做运行时结构校验；协议差异审计使用当前 CLI 实际生成结果，不再因兼容补丁版本直接拒绝启动。
- Windows 桌面端会解析 npm 安装生成的 `codex.cmd`，并通过官方 Node 入口启动 Codex；版本探测、管家 app-server 与 `$codex` 单轮通道复用同一入口。
- 管家设置新增可持久化的 Codex 模型与推理强度；模型留空时沿用 CLI 默认值，配置变化会在下一问前重建常驻线程。

## v0.20.0 - 2026-07-17

### 新增

- 新增独立一级入口「AI 助手」：DeepSeek 优先把自然语言路由为跨消息、会话、联系人、待办、日程和 ADO 数据搜索，也可查询工作项、PR、构建并生成工作项创建草案；Provider 不可用时显式命令安全回退到本地规则。
- 新增独立一级入口「Codex」：桌面端可选择并按账号记住本地工作目录，新建或恢复隔离的 Codex 会话，查看回复与本地过程，并在页面内审批命令、文件变更和增量权限。
- 完成 M11 应用生态：`@rcx/app-sdk` 成为 manifest 与 Bridge 的公开类型契约，`create-rcx-app` / `rcx-app` 提供脚手架、校验和回环地址开发预览。
- 官方样板扩展为看板、投票和值班表；全部只使用公开能力和最小权限，不依赖宿主私有 API。
- 新增固定版本的一键 Web 自部署栈，包含 RocketX、Rocket.Chat 8.6.1 与 MongoDB 7.0.21，并提供同源 API、WebSocket、文件和头像反代。
- 补齐英文主 README、中文入口、应用开发、兼容矩阵、贡献、安全与第三方许可文档。

### 发布工程

- 统一仓库、Web、桌面、SDK、CLI 与桥接服务版本为 0.20.0，并把 Codex 0.144.4 的 671 个协议生成文件纳入 CI 一致性门禁。
- 三平台 Release 工作流先执行协议、类型、测试、应用生态和 Web 构建门禁，再核验 Windows、macOS、Linux 产物、Updater 元数据与签名，并生成可直接校验的 `SHA256SUMS.txt`。
- 标签只能来自版本完全一致的最新 `main`；外部开发者 30 分钟验收与真实 README PNG/GIF 仅在进入 1.0 及以上时成为强制成熟度门禁。桌面构建只准备草稿，npm 与 GitHub Release 均由受保护的独立工作流显式发布。
- 本地 clean-room 应用生态、三服务 Docker、真实 Rocket.Chat、Codex app-server、Agent Runner、Rust 和 Windows Release 已通过；v0.20.0 正式标签仍以三平台 CI 和 npm 包公开可见为发布门禁。

### 安全

- AI 助手的只读查询可直接执行，工作项创建只生成草案并复用既有创建窗口做最终确认；模型不能直接写入 ADO。Codex 继续只挂载所选目录，默认只读，敏感路径、网络权限和未展示路径的文件变更保持拒绝。
- CLI 开发服务只绑定回环地址；应用 manifest、entry 路径和权限继续由 SDK 单一解析器校验，不为开发模式放宽宿主 CSP。
- 发布确认输入只通过工作流环境变量进入 shell；同版本 npm 包已存在时必须与标签提交一致，避免重跑覆盖或命令注入。
- Compose 明确定位为本地/评估基线；生产部署仍必须配置 TLS、强凭据、网络收敛与备份恢复。

## v0.19.0 - 2026-07-17

### 新增

- 完成 M10 IP Messenger 共存模式：桌面端按需监听 UDP/TCP 2425，支持成员发现、普通消息确认重试和普通文件拉取。
- 消息侧栏新增独立的本地兼容频道，可选择在线 IP Messenger 联系人发送消息或文件；局域网消息同时进入「今日」收件箱。
- 设置页新增默认关闭的兼容模式开关、端口冲突错误和在线联系人状态，不影响 M9 可信 LAN。
- 原生协议支持标准 UTF-8/CP932 与飞秋 GBK fixture；官方 IP Messenger 5.8.3 已完成真实发现、消息和文件互通验收。

### 安全

- IPMSG peer 明确标记为未认证旧协议身份，不复用 M9 固定公钥、可信设备或 Rocket.Chat 会话动作。
- 收到的文件必须由用户显式下载，只写入应用数据目录；文件名拒绝路径穿越，临时文件完整接收后才发布。
- 飞秋公开二进制因无签名且当前宿主缺少可用隔离环境而未执行；按蓝图收缩为原版 IP Messenger 真实互通，不虚报飞秋运行时兼容。

## v0.18.0 - 2026-07-17

### 新增

- 完成 M9 可信局域网：mDNS 主发现、TTL=1 的 UDP 组播兜底、Rocket.Chat 认证通道设备公钥交换，以及 Ed25519 固定公钥双向挑战应答。
- 桌面端文件发送在可信单人会话中自动使用原生 TCP；固定 1 MiB 分片、最多四路并发、缺块续传、分片和整文件 BLAKE3 校验，并显示实测速率。
- Rocket.Chat 不可达时，普通消息可经可信 LAN 投递；作者使用稳定消息 ID 从 IndexedDB outbox 幂等回灌，参与会话的设备保留原始时间。
- 应用能力总线新增 `lan.peers` 与 `lan.send`，分别受 `lan:discover`、`lan:transfer` 权限控制；peer 输出不包含 IP、端口或设备公钥。
- 桌面设置新增 LAN 与离线回灌诊断，明确当前可信设备数量及服务器消息自定义字段能力。

### 安全

- 广播中的 userId、公钥和地址永远只作为发现候选；未在 Rocket.Chat 认证会话中固定公钥的设备不能建立 LAN 连接。
- LAN 文件名拒绝路径穿越，接收文件只写应用数据目录；每片校验后写入临时文件，整文件校验通过才发布。
- Rocket.Chat 回退上传前读取服务器文件大小上限，避免把超限大文件整体载入 WebView 内存。

## v0.17.0 - 2026-07-17

### 新增

- 完成 M8 共享 Agent：Rocket.Chat 线程直接承载 Codex 长会话，支持会话租约、恢复、串行命令队列、成员加入审批和本地过程面板。
- Agent 上下文新增引用消息整条线程、参与者、关联 ADO 工作项和只读临时附件；宿主可切换“仅自己”并用 `/exit` 结束会话。
- 接入锁定版本的 Codex app-server 协议，生成类型、真实 stdio 握手、流式回复、服务端主动请求与进程中断均由薄适配层处理。
- 新增只读优先的工作区安全边界、显式敏感路径请求拒绝、输出密钥脱敏和危险动作宿主审批。
- 新增每会话独立的 Docker Agent Runner；仅挂载当前工作区、只读上下文附件和只读 Codex 认证文件，支持状态诊断、一键安装与容器终止后的 thread resume。
- 新增可选 Agent Bot 身份；凭据仅存系统凭据库，且只能向配置所属的 Rocket.Chat 服务器发送。
- 新增反向 MCP stdio 入口，向外部 Agent 提供会话列表、线程上下文和房间历史三个只读工具。

### 安全

- Codex 默认运行在固定 Linux Runner 的只读权限配置中；`.env`、密钥目录和认证文件由 bubblewrap 拒绝，写工作区、执行命令及其他高影响请求仍须当前宿主批准。
- 反向 MCP 与 Agent Bot 的 Rocket.Chat token 不接受命令行、环境变量或明文配置文件输入，状态接口也不返回 token。

## v0.16.0 - 2026-07-17

### 新增

- 完成 M7 AI 管家：新增 OpenAI-compatible、Anthropic 与 Azure OpenAI Provider，总结、结构化提取、晨报/晚间回顾统一走可按能力路由的 AI 总线；DeepSeek V4 已完成实网验收。
- 新增统一收件箱「今日」，聚合直接 @我、到期/逾期待办、今日日程和分配给我的 ADO 工作项，支持处理进度、原上下文跳转及 AI 回顾。
- `/summary` 可无副作用分页收集完整未读历史；消息操作可让 AI 预填待办或 ADO 工作项。
- Ctrl+K 新增语义搜索模式，向量索引按服务器、账号、成员房间及 embedding 模型隔离，并支持增量更新和模型变化重建。
- 通知默认按会话聚合，直接 @我、P1 与紧急关键词可配置穿透；内置基线/dogfood 统计，衡量每日通知弹窗下降比例。
- 新增 `$codex` 单轮快速通道，以只读、临时沙箱执行本机 Codex CLI，并把完整结果回帖到当前会话。

### 安全

- AI 密钥仅保存在操作系统凭据库；网页环境只提供当前会话内存回退，不写入 localStorage 或 IndexedDB。
- 每项 AI 能力可独立限制为本地 Provider，调用结果写入不含提示词和密钥的本地审计日志。
- `$codex` 提示词只通过 stdin 传递，命令参数固定为只读与临时执行，并设置五分钟超时。

## v0.15.0 - 2026-07-17

### 新增

- 落地 M6 扩展内核：支持 12 类扩展点声明，首批打通导航模块、右侧面板、消息动作与渲染、斜杠命令、输入触发和实体链接。
- 新增 `@rcx/app-sdk` 与 `@rcx/rcx-store`，提供 JSON-RPC Bridge 客户端、IndexedDB 应用分区存储、审计、向量和离线队列基础。
- 应用设置页支持本地目录与 URL + SHA-256 安装、启停、敏感权限编辑和卸载；随仓库提供 Hello 与消息看板样例。
- 接入 Tauri updater + process 插件、GitHub Releases 更新源、签名产物和更新后重启流程。

### 安全

- 主窗口 CSP 收紧，iframe 使用无同源权限的 `sandbox="allow-scripts"` 与独立 CSP，Bridge 改为一次性 `MessageChannel`。
- 移除全盘文件和静态宽 HTTP 授权；宿主 HTTP 请求按精确 origin 动态授权，应用出网额外受 `netAllow` 白名单与权限闸门约束。
- 远程应用不得申请 `agent:spawn` / `process:spawn`；所有能力调用均先鉴权并写入本地审计日志。

## v0.14.11 - 2026-07-17

### 新增

- 消息搜索提供明确的“搜索全部”入口；需要完整历史时可主动扩大到所有会话，并继续向下滚动加载更早结果。

### 优化

- 输入关键词时默认先搜索本机已加载消息和当前会话，避免每次搜索都立即扫描全部会话，降低等待时间和 Rocket.Chat 服务端压力。
- 搜索范围、加载进度和完成状态会直接显示在面板中；修改关键词后自动回到轻量搜索，不会沿用上一次全量范围。

### 文档

- 产品蓝图更新为 v2，以 GTD 与注意力保护为双支柱，重新定义 M6~M11、稳定化轨道和开源发布门禁。
- 仓库采用 MIT License，并将开发环境的 Rocket.Chat 镜像固定为已验证的 8.6.1，避免新环境因 `latest` 漂移而失去可复现性。

## v0.14.10 - 2026-07-17

### 优化

- 消息搜索首批显示 20 条，滚动到底后自动加载下一批；服务端全局搜索按 20 条递增请求，逐会话回退使用 `offset` 分页，不再把 20 条作为总结果上限。
- 搜索分页结果缓存从最近 20 个查询收敛到 5 个，超过 200 条的首批结果不跨查询缓存，避免单次查询结果增多后放大内存占用。

### 修复

- 修复 Windows 桌面端导出诊断日志时被 Tauri 文件命令 ACL 拒绝的问题；继续沿用现有文件写入权限，不扩大文件系统授权范围。

## v0.14.9 - 2026-07-16

### 优化

- 全局搜索会先从本机已加载消息中立即返回结果，再按最近会话优先分批补全完整历史，不再等待所有会话搜索结束后才显示消息。
- 搜索状态分别提示联系人/频道和完整历史消息，远端历史搜索失败时仍保留本机已找到的结果。

### 修复

- 已退出或已删除的私有会话不会通过本机消息缓存重新出现在搜索结果中。

## v0.14.8 - 2026-07-16

### 新增

- Azure DevOps 工作项列表支持按当前查询结果中的父子关系分层显示，并可逐级展开或折叠；搜索和状态筛选会保留命中项的祖先路径。

### 修复

- 修复从搜索结果或通知定位过旧消息后，重新打开会话可能先滚到最新消息、随后又向上回弹的问题。
- 修复 Azure DevOps 树查询中重复关系可能占用结果上限、漏掉后续唯一工作项的问题。

## v0.14.7 - 2026-07-16

### 修复

- 修复部分 Rocket.Chat 服务器未开启全局消息搜索时，快捷搜索会把服务端空结果误判为“没有相关消息”的问题。
- 全局搜索不可用时自动低并发查找全部可访问会话的完整历史，只在客户端保留最近 20 条候选；相同范围的成功查询会短时复用，兼顾搜索完整性与资源占用。

## v0.14.6 - 2026-07-16

### 修复

- 修复打开或重复点击会话时，消息列表可能在布局稳定前完成首次滚动，导致没有停在最新消息的问题。
- 消息内容异步撑高、输入区或窗口改变滚动视口高度时，继续保持最新消息可见。

## v0.14.5 - 2026-07-16

### 改进

- 长时间运行时只完整保留当前和最近使用的会话数据，较早会话保留消息预览并在再次打开时重新加载；Azure DevOps 悬停查询也增加容量和时效边界，减少持续增长的内存占用。
- 通讯录、成员列表和搜索结果中的离屏头像改为接近视口后再加载，头像与聊天图片使用独立缓存，减少无效请求和相互淘汰。

### 修复

- 修复从消息切到大通讯录再返回后，常用头像可能变成空白或需要滚动才重新出现的问题。
- 修复切换 Rocket.Chat 服务器或账号时，旧会话迟到的历史、角色或回执响应可能写入新会话状态的问题。

## v0.14.4 - 2026-07-16

### 新增

- 隐藏会话增加独立分组，可直接恢复并打开，不再只能等待新消息重新出现。

### 改进

- 默认发送方式改为 Enter 发送、Alt+Enter 换行；设置中的 Ctrl+Enter 发送模式继续保留。
- 多选态增加明确的消息勾选按钮，批量删除只处理自己的消息并按顺序完成。
- 消息操作统一显示“删除”，不再按消息时间在“撤回”和“删除”之间切换。

### 修复

- 修复多选消息点击不稳定，以及并发批量删除可能让已删除消息重新出现的问题。
- 修复引用图片在 Rocket.Chat 服务端展开为嵌套附件后不显示的问题。

## v0.14.3 - 2026-07-16

### 新增

- 消息多选工具栏支持直接复制、逐条转发、合并转发和 Markdown 导出；文字、图片与文件说明共用同一输出规则。
- 通知设置增加独立的任务栏窗口闪烁开关，不再与托盘图标闪烁混为一项。

### 改进

- 多选消息默认使用逐条转发，完整保留 Rocket.Chat 原生图片和文件结构；合并转发作为可选操作且不再附带原发送人信息。
- 全局搜索的“全部”结果把联系人和频道置于最上方，减少从搜索发起会话的操作距离。
- 桌面头像 objectURL 缓存限制为 128 项并安全回收未使用资源；切换会话时只保留当前房间的实时订阅，降低长期运行的 WebView2 内存与事件分发压力。

### 修复

- 修复多选状态提示可按 Esc 取消、但实际没有响应 Esc 的问题。
- 修复附件消息无法通过单条“复制”操作输出内容的问题。

## v0.14.2 - 2026-07-16

### 改进

- 增加 Windows 桌面端 30 分钟内存趋势验收，统一统计 RocketX 与 WebView2 子进程的私有内存、峰值和增长，并输出 CSV 供回归比较。

### 修复

- 修复点击消息通知只打开会话但不能定位到对应消息，以及重复点击当前会话时仍停留在较早历史位置的问题。
- 修复群组头像未使用 Rocket.Chat 房间头像、切换服务器或账号时可能短暂复用旧头像，以及头像加载期间出现空白的问题。

## v0.14.1 - 2026-07-16

### 改进

- 托盘悬停时展示未读会话数、未读总数和分会话摘要；通知设置中可关闭托盘图标闪烁，同时保留未读数字。

### 修复

- 修复 Windows 托盘闪烁时透明帧可能显示为黑色方块的问题，改为保留透明通道的明暗交替。
- 修复引用回复发送后被即时响应覆盖、只在发送前界面短暂显示引用内容的问题。

## v0.14.0 - 2026-07-16

### 新增

- 新用户可通过可恢复的首次引导完成 Rocket.Chat 登录和 Azure DevOps 配置；ADO 暂不可用时可跳过，进入主界面后继续完成会话、消息与通知清单。
- Windows 全局快捷键可从任意位置打开统一指令中心，优先处理未读，并搜索会话、消息、联系人、文件和工作数据。
- 搜索支持按发送人、时间和文件类型筛选；常用文件使用有边界的本地索引，不需要逐个会话发起请求。
- Windows 桌面端支持开机自启、单实例唤回、通知点击直达会话，以及脱敏的本地诊断日志导出。
- 会话列表宽度、分组栏和高频快捷键可按个人习惯调整，并支持连续跳转到下一条未读。

### 改进

- 通知权限改为用户主动启用，不再在登录后静默申请；首用清单可永久跳过且不会重复提醒。
- 创建 Azure DevOps 工作项时会记住当前账号和连接最近选择的项目，复用现有层级模板。
- Azure DevOps PR 卡片展示发起人、评审进度和服务端标记的必审组；“我提的 PR”只显示活动项。
- 全局搜索优先使用 Rocket.Chat 服务端能力，并在不可用时以受控并发回退，避免请求风暴和旧结果覆盖新查询。

### 修复

- 修复切换 Rocket.Chat 服务器或账号后，引导、布局和 Azure DevOps 项目选择可能串用的问题。
- 修复桌面通知导航接受无效房间标识、重复启动产生多个窗口，以及较早搜索请求覆盖当前结果的问题。

## v0.13.0 - 2026-07-16

### 新增

- Azure DevOps PR 与构建链接可在消息中直接展开为摘要卡片；加载失败时仍保留可点击的原链接。
- Windows 托盘图标会在有未读消息时闪烁，并在未读清零、退出或重载时可靠恢复。

### 改进

- 层级工作项按 Azure DevOps Server 的真实过程配置生成，兼容 Basic、Scrum、CMMI 与自定义流程。
- 未加入的公开讨论仍可查看和发送消息；加入后才启用订阅通知与已读同步。
- 首次打开会话默认滚动到最新消息，未读分割线仅作视觉提示。
- 任务栏未读提醒不再依赖桌面通知开关，并继续遵守免打扰与当前窗口焦点状态。

### 修复

- 修复公开讨论误用频道加入接口导致 `error-room-not-found` 的问题；旧版服务端仅在 `rooms.join` 返回 404 时回退 DDP。
- 修复已有讨论订阅未及时刷新、进入讨论后未读无法清除，以及未订阅讨论错误触发通知的问题。
- 修复分页首条被误判为未读边界、托盘异步旧帧覆盖正常图标等竞态。
- 78 项专项回归纳入持续集成，覆盖 ADO 卡片、讨论访问、初始滚动、任务栏与托盘状态。

## v0.12.1 - 2026-07-15

### 改进

- 快捷搜索不再因空结果或实时会话更新向 Rocket.Chat 连续发送逐房间请求，并限制回退搜索的并发量。
- 通讯录与房间成员分页增加人数、页数和无进展保护；多个面板同时读取成员时复用同一请求。
- 46 项并发、分页、信任边界与状态隔离回归测试纳入持续集成。

### 修复

- 修复快捷搜索无法按拼音找到中文联系人，以及较早搜索结果覆盖当前关键词的问题。
- 修复通讯录重复页、成员列表重复页或异常总数可能造成长时间请求和残缺结果的问题。
- 修复切换房间后旧成员请求回写当前面板，以及邀请成员时旧快照覆盖新名单的问题。
- 修复切换 Azure DevOps 服务器时旧刷新覆盖新配置、数据和错误状态的问题。
- 修复切换或清空 Azure DevOps 连接后，工作项链接仍可能指向旧服务器的问题。
- 修复多个 Azure DevOps 自定义查询共用加载、错误和缓存状态的问题。
- 修复自定义 Azure DevOps 查询跨账号或服务器复用、外部伪装链接可被保存，以及升级迁移可能误删其他服务器旧查询的问题。
- 修复邀请群外成员期间切换会话时，消息可能被发送到新会话的问题。
- 修复搜索关键词变化时短暂显示上一关键词结果，以及部分重复分页静默缺少用户的问题。
- 修复快速变化未读数时，较慢的旧任务栏角标最后覆盖最新值的问题。

## v0.12.0 - 2026-07-15

### 新增

- 快捷搜索同时覆盖会话、跨会话消息、联系人和频道，并支持中文拼音与备注名。
- 通讯录可完整加载 Rocket.Chat 用户目录，成员与文件列表支持服务端分页。
- 从聊天创建 Azure DevOps 工作项时，按项目过程动态加载真实工作项类型。

### 改进

- 优化消息列表滚动锚点、窄窗口布局、线程与侧栏高度、PDF 预览资源回收。
- 完善合并转发和跨房间附件处理，保留可复用内容并阻止原房间受保护文件链接泄露。
- Azure DevOps Bridge 自动识别当前身份，并按当前用户筛选工作项、PR 与构建。
- 统一模态弹窗的 Esc、焦点陷阱和焦点恢复行为。

### 修复

- 修复 Rocket.Chat 文件重定向到外部地址时可能继续携带认证头的问题。
- 修复成员邀请后被较早请求的旧名单覆盖，以及刷新失败时无法可靠重试的问题。
- 修复 Azure DevOps Server 2022 不存在的截止日期字段导致 Bridge 请求失败的问题。
- 修复工作项类型加载失败后仍可使用陈旧类型创建、错误配置被误报为连接成功的问题。
- 修复实时消息更新反复重启快捷搜索，以及创建工作项过程中关闭弹窗可能造成重复提交的问题。
- 修复收藏链接协议校验、弹窗键盘操作、窄视口和多项工作台数据边界。
