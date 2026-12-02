import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('一级「工作」入口一键直达：默认紧凑列表、简短一两句概括、行内直接改状态与主动巡检一键处理', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  const { pageErrors } = await bootAuthenticated(page);

  // 注入模拟工作、冗长 Markdown 原始回复与停滞/未提交 Git 状态
  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const [{ useWorkLedger }, { useWorkPanelView }, bridge] = await Promise.all([
      load('/src/stores/workLedger.ts'),
      load('/src/stores/workPanelView.ts'),
      load('/src/agent/superAgentBridge.ts'),
    ]);
    bridge.setSuperAgentRuntimeDriversForTests({
      isDesktop: () => false,
      discoverLocalSessions: async () => [],
    });

    const now = Date.now();
    const HOUR = 3_600_000;
    const base = await useWorkLedger.getState().createCard({
      title: '重构支付回调幂等校验',
      goal: '避免网关重试时重复入账',
      stage: 'in_progress',
      acceptance: ['回调重试幂等单测通过'],
      enroll: true,
      priority: 2,
      projectKey: 'PaymentCore',
    });
    const stalled = await useWorkLedger.getState().createCard({
      title: '清理历史日志归档任务',
      goal: '归档 90 天前的审计日志',
      stage: 'in_progress',
      priority: 3,
      projectKey: 'OpsTools',
    });

    const verboseMarkdown = [
      '### 详细排查过程',
      '',
      '好的，我已经帮你检查了整个仓库的全部代码目录！',
      '```ts',
      'function verifyCallback() { return true; }',
      '```',
      '- 已定位订单流水中缺少唯一幂等键约束，完成了防重索引补丁。',
      '- 下一步只需在预发环境跑通回归验证即可上线。',
      '- 下面是长达几十行的冗余附录说明一。',
      '- 下面是长达几十行的冗余附录说明二。',
    ].join('\n');

    useWorkLedger.setState({
      cards: [
        { ...base, updatedAt: now - 300_000 },
        {
          ...stalled,
          createdAt: now - 5 * HOUR,
          updatedAt: now - 5 * HOUR,
          state: { ...stalled.state, stage: 'in_progress', updatedAt: now - 5 * HOUR },
        },
      ],
      sessions: [
        {
          id: 'sess-pay-1',
          todoId: base.id,
          runtime: 'acp',
          origin: 'native_cli',
          nativeSessionId: 'codex-pay-1',
          sourceScope: 'codex:default',
          title: '支付回调幂等修复',
          workspaceRoot: 'D:/Repos/PaymentCore',
          visibility: 'private',
          runtimeStatus: 'running',
          accountScope: localStorage.getItem('rcx-owner'),
          hostDeviceId: null,
          controlEndpoint: null,
          controlMode: 'readonly',
          controlReason: 'active_external_writer',
          configSnapshotJson: JSON.stringify({
            provider: 'codex',
            preview: verboseMarkdown,
          }),
          createdAt: now - 600_000,
          updatedAt: now - 120_000,
          lastVerifiedAt: now,
        },
      ],
      evidences: [],
      actions: [],
      links: [],
      events: [],
      hydrated: true,
      loading: false,
      lastError: null,
      hydrate: async () => {},
    });

    useWorkPanelView.getState().setGitBrief({
      workspaceRoot: 'D:/Repos/PaymentCore',
      branch: 'fix/idempotent-callback',
      dirtyCount: 4,
      ahead: 1,
      behind: 0,
      headSha: 'a1b2c3d4',
      updatedAt: now,
    });
  });

  // 1. 验证左侧主导航一级「工作」入口与角标，只需点 1 下直达工作面板！
  const nav = page.getByRole('navigation', { name: 'RocketX 主导航' });
  const workNavBtn = nav.getByRole('button', { name: /^工作(\s|$)/ });
  await expect(workNavBtn).toBeVisible();
  await workNavBtn.click();

  const boardRegion = page.getByRole('region', { name: '工作看板' });
  await expect(boardRegion).toBeVisible();

  // 2. 验证默认是紧凑分组列表视图 (data-layout="list")，不是四列大卡片
  await expect(boardRegion).toHaveAttribute('data-layout', 'list');
  await expect(page.getByRole('button', { name: '列表', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // 3. 验证精炼摘要：剥离大片 Markdown 与代码块，只展示简短 1-2 句概括 + 分支与未提交数
  const payRow = page.getByRole('button', { name: '重构支付回调幂等校验', exact: true }).locator('..');
  await expect(payRow).toContainText('已定位订单流水中缺少唯一幂等键约束');
  await expect(payRow).not.toContainText('function verifyCallback');
  await expect(payRow).not.toContainText('冗余附录说明二');
  await expect(payRow).toContainText('fix/idempotent-callback');
  await expect(payRow).toContainText('4 处未提交');

  // 4. 验证顶部 AI 主动巡检栏识别停滞工作，支持一键转为「待验收」
  const inspectionList = page.getByRole('list', { name: 'AI 主动工作巡检建议' });
  await expect(inspectionList).toContainText('「清理历史日志归档任务」已停滞');
  await inspectionList.getByRole('button', { name: '转为待验收' }).click();
  await expect(page.getByRole('region', { name: '结果待看', exact: true })).toContainText('清理历史日志归档任务');

  // 5. 验证行内直接点击状态胶囊修改状态，并支持一键勾选完成（即使是有验收条件的受跟进卡片）
  await payRow.getByRole('button', { name: /修改「重构支付回调幂等校验」状态/ }).click();
  const statusMenu = page.getByRole('menu', { name: '工作状态与优先级菜单' });
  await expect(statusMenu).toBeVisible();
  await statusMenu.getByRole('menuitem', { name: '待验收' }).click();
  await expect(page.getByRole('region', { name: '结果待看', exact: true })).toContainText('重构支付回调幂等校验');

  // 一键勾选完成
  await payRow.getByRole('button', { name: '标记工作已完成：重构支付回调幂等校验' }).click();
  await page.getByText(/历史完成记录/).click();
  await expect(page.getByRole('region', { name: '历史完成记录' })).toContainText('重构支付回调幂等校验');

  // 6. 验证一键切换到「看板」视图
  await page.getByRole('button', { name: '看板', exact: true }).click();
  await expect(boardRegion).toHaveAttribute('data-layout', 'kanban');

  expect(pageErrors).toEqual([]);
});
