import { expect, test, type Page } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test.describe.configure({ timeout: 60_000 });

const CJK_RE = /[\u4e00-\u9fff]/;

async function bootPotetoButler(
  page: Page,
  options: { openButler?: boolean; locale?: 'zh-CN' | 'en-US' } = {},
): Promise<{ pageErrors: string[]; accountScope: string; botId: string }> {
  const { openButler = true, locale = 'zh-CN' } = options;
  await page.setViewportSize({ width: 1360, height: 840 });
  await page.addInitScript((initialLocale) => {
    localStorage.setItem('rcx-locale', initialLocale);
  }, locale);

  const { pageErrors } = await bootAuthenticated(page);

  const { accountScope, botId } = await page.evaluate(async () => {
    const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
    const [
      { useUI },
      { resolveButlerAccountScope },
      { useBotProfiles },
      { useBotLookAround },
      { useBotTrust },
      { useVetoFeedback },
      { BUILTIN_BUTLER_BOT_ID },
    ] = await Promise.all([
      load('/src/stores/ui.ts'),
      load('/src/stores/butlerMemory.ts'),
      load('/src/stores/botProfiles.ts'),
      load('/src/stores/botLookAround.ts'),
      load('/src/stores/botTrust.ts'),
      load('/src/stores/vetoFeedback.ts'),
      load('/src/lib/botProfiles.ts'),
    ]);

    const scope = resolveButlerAccountScope();
    useBotLookAround.getState().resetForScope(scope);
    useBotTrust.getState().resetForScope(scope);
    useVetoFeedback.getState().resetForScope(scope);
    const bots = await useBotProfiles.getState().hydrateBots(scope);
    const activeBotId = bots[0]?.id ?? BUILTIN_BUTLER_BOT_ID;

    useUI.setState({
      aiRuntimeProvider: 'pi',
      aiRuntimeProbing: false,
      navRailCollapsed: false,
      butlerSidebarCollapsed: false,
    });

    return { accountScope: scope, botId: activeBotId };
  });

  if (openButler) {
    await page
      .getByRole('navigation', { name: /^(?:RocketX 主导航|RocketX Primary Navigation)$/ })
      .getByRole('button', { name: /^(?:管家|Butler)/ })
      .click();
    await expect(page.getByTestId('ketchup-home-surface')).toBeVisible({ timeout: 20_000 });
  }

  return { pageErrors, accountScope, botId };
}

test('默认 butler-view 落在简报页，侧栏一级导航仅显示简报/对话/权限与规则，旧入口折叠在更多功能内', async ({ page }) => {
  const { pageErrors } = await bootPotetoButler(page);

  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible({ timeout: 20_000 });
  const collabNav = page.getByRole('navigation', { name: 'AI 协作', exact: true });
  await expect(collabNav).toBeVisible();

  const visibleButtons = (await collabNav.getByRole('button').allTextContents()).map((t) => t.trim());
  expect(visibleButtons).toHaveLength(3);
  expect(visibleButtons[0]).toMatch(/^简报(?:\d+|99\+)?$/);
  expect(visibleButtons[1]).toMatch(/^对话$/);
  expect(visibleButtons[2]).toMatch(/^权限与规则(?:\d+)?$/);
  await expect(collabNav.getByRole('button', { name: /^简报/ })).toHaveAttribute('aria-current', 'page');

  const moreDetails = collabNav.locator('details.work-first-more-features');
  await expect(moreDetails).toBeVisible();
  await expect(moreDetails).not.toHaveAttribute('open', '');
  await expect(collabNav.getByRole('button', { name: '我的工作', exact: true })).toBeHidden();
  await expect(collabNav.getByRole('button', { name: 'Token 用量', exact: true })).toBeHidden();

  await moreDetails.locator('> summary').click();
  await expect(moreDetails).toHaveAttribute('open', '');
  await expect(collabNav.getByRole('button', { name: '我的工作', exact: true })).toBeVisible();
  await expect(collabNav.getByRole('button', { name: 'Token 用量', exact: true })).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('空白页示例、文件和设置只改草稿，切换页面后返回仍可继续编辑', async ({ page }) => {
  const { pageErrors } = await bootPotetoButler(page);
  const home = page.getByTestId('ketchup-home-surface');
  const bar = home.getByTestId('ketchup-goal-bar');
  const input = bar.getByTestId('ketchup-goal-input');
  await expect(home.getByRole('heading', { name: '想做点什么？' })).toBeVisible();
  await expect(bar.getByTestId('ketchup-goal-submit')).toBeDisabled();
  await bar.getByRole('button', { name: '检查项目里的最新改动' }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/检查当前项目的改动/);
  await bar.locator('input[type="file"]').setInputFiles({
    name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('只列出重点。'),
  });
  await expect(input).toHaveValue(/\n只列出重点。$/);
  const draft = await input.inputValue();
  const options = bar.getByRole('button', { name: /任务设置/ });
  await options.click();
  await bar.getByRole('radio', { name: '先问清楚' }).click();
  await bar.getByTestId('ketchup-predicate-input').fill('列出风险');
  await page.keyboard.press('Escape');
  await expect(options).toBeFocused();
  await input.press('Enter');
  await expect(bar.getByRole('status')).toContainText('请在桌面端配置模型');
  await expect(input).toHaveValue(draft);
  await bar.getByRole('button', { name: '任务看板' }).click();
  await expect(home).toBeHidden();
  await page.getByRole('button', { name: '新管家对话' }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await expect(options).toContainText('先问清楚');
  await options.click();
  await expect(bar.getByTestId('ketchup-predicate-input')).toHaveValue('列出风险');
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(input).toBeInViewport();
  expect(await home.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('关联 vetoActionId 的待决 veto 与主动建议去重为 1 张卡片，侧栏与 NavRail 徽标严格一致', async ({ page }) => {
  const { pageErrors, accountScope, botId } = await bootPotetoButler(page, { openButler: false });

  await page.evaluate(
    async ({ scope, targetBotId }) => {
      const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
      const [{ useBotTrust }, { useBotLookAround }] = await Promise.all([
        load('/src/stores/botTrust.ts'),
        load('/src/stores/botLookAround.ts'),
      ]);

      const veto = await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'delegate_worker',
        title: '修复 PR #412 类型检查失败',
        summary: '在隔离 worktree 中补齐缺失的导出类型并运行验证。',
        payloadJson: JSON.stringify({ prompt: 'fix typecheck in PR #412' }),
        evidenceJson: JSON.stringify({ summary: 'tsc --noEmit 报告 1 个缺失导出' }),
        delaySeconds: 3600,
      });

      const created = useBotLookAround.getState().upsertSuggestions(scope, targetBotId, [
        {
          dedupeKey: 'pr-412-typecheck',
          source: 'github',
          kind: 'ci_failed',
          severity: 'high',
          title: 'PR #412 CI 检查失败（已转入否决队列）',
          why: 'typecheck 步骤失败，已排队自动修复。',
          ask: '修复缺失的导出类型',
          vetoActionId: veto.id,
        },
      ]);
      if (created[0]) {
        useBotLookAround.getState().attachVetoToSuggestion(scope, created[0].id, veto.id);
      }
    },
    { scope: accountScope, targetBotId: botId },
  );

  // Even before opening Butler (while the linked suggestion is still unseen), NavRail must count 1, not 2.
  const rail = page.getByRole('navigation', { name: 'RocketX 主导航' });
  const workspaceMenu = rail.getByRole('button', { name: 'RocketX', exact: true });
  const navRailBadge = page.getByTestId('nav-butler-proactive-badge');
  await expect(rail.getByRole('button', { name: /^管家/ })).toHaveAccessibleName(/管家 · 1 项待关注/);
  await workspaceMenu.click();
  await expect(navRailBadge).toHaveText('1');

  await page
    .getByRole('navigation', { name: 'RocketX 主导航' })
    .getByRole('button', { name: /^管家/ })
    .click();

  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible({ timeout: 20_000 });
  const cards = page.getByTestId('ketchup-decision-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('修复 PR #412 类型检查失败');

  const ketchupBtn = page
    .getByRole('navigation', { name: 'AI 协作', exact: true })
    .getByRole('button', { name: /^简报/ });
  await expect(ketchupBtn).toHaveText('简报1');
  await workspaceMenu.click();
  await expect(navRailBadge).toHaveText('1');
  await page.keyboard.press('Escape');
  await page.getByTitle('常用工具', { exact: true }).click();
  // A single assistant shares its inbox with the brief. Only the brief needs a count.
  await expect(page.getByTestId('bot-roster-proactive-badge')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '我的助手列表' }).getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '新管家对话' })).toHaveCount(1);

  expect(pageErrors).toEqual([]);
});

test('键盘分诊 J/K/D/V/Escape 正常工作，且在目标输入框打字时不会误触发卡片抽屉', async ({ page }) => {
  const { pageErrors, accountScope, botId } = await bootPotetoButler(page);

  await page.evaluate(
    async ({ scope, targetBotId }) => {
      const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
      const { useBotTrust } = await load('/src/stores/botTrust.ts');

      await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'delegate_worker',
        title: '分诊任务 Alpha：补充单元测试',
        summary: '为解析器边界条件补充最小回归测试。',
        payloadJson: JSON.stringify({ task: 'alpha' }),
        evidenceJson: JSON.stringify({ summary: '证据 Alpha：覆盖率为 62%' }),
        delaySeconds: 1800,
      });
      await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'delegate_worker',
        title: '分诊任务 Beta：收敛导出符号',
        summary: '移除未使用的内部 helper 导出。',
        payloadJson: JSON.stringify({ task: 'beta' }),
        evidenceJson: JSON.stringify({ summary: '证据 Beta：2 处未引用导出' }),
        delaySeconds: 3600,
      });
    },
    { scope: accountScope, targetBotId: botId },
  );

  const cards = page.getByTestId('ketchup-decision-card');
  await expect(cards).toHaveCount(2);

  // Move focus away from sidebar buttons so global single-key shortcuts are active.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });

  await expect(cards.nth(0)).toHaveAttribute('data-focused', 'true');
  await expect(cards.nth(1)).toHaveAttribute('data-focused', 'false');

  await page.keyboard.press('j');
  await expect(cards.nth(0)).toHaveAttribute('data-focused', 'false');
  await expect(cards.nth(1)).toHaveAttribute('data-focused', 'true');

  await page.keyboard.press('k');
  await expect(cards.nth(0)).toHaveAttribute('data-focused', 'true');
  await expect(cards.nth(1)).toHaveAttribute('data-focused', 'false');

  await page.keyboard.press('d');
  await expect(cards.nth(0).getByTestId('ketchup-evidence-drawer')).toBeVisible();
  await page.keyboard.press('d');
  await expect(page.getByTestId('ketchup-evidence-drawer')).toHaveCount(0);

  await page.keyboard.press('v');
  await expect(cards.nth(0).getByTestId('ketchup-veto-teach')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ketchup-veto-teach')).toHaveCount(0);

  // Typing j/k/v/d inside ketchup-goal-bar input must never toggle drawers or move card focus.
  const goalInput = page.getByTestId('ketchup-goal-bar').getByTestId('ketchup-goal-input');
  await goalInput.click();
  await page.keyboard.type('jkvd');
  await expect(goalInput).toHaveValue('jkvd');
  await expect(cards.nth(0)).toHaveAttribute('data-focused', 'true');
  await expect(page.getByTestId('ketchup-evidence-drawer')).toHaveCount(0);
  await expect(page.getByTestId('ketchup-veto-teach')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test('不可逆动作 git_push_pr 必须经过两步确认，取消后保持 pending 不执行', async ({ page }) => {
  const { pageErrors, accountScope, botId } = await bootPotetoButler(page);

  const vetoId = await page.evaluate(
    async ({ scope, targetBotId }) => {
      const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
      const { useBotTrust } = await load('/src/stores/botTrust.ts');
      const created = await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'git_push_pr',
        title: '推送分支并打开 PR #508',
        summary: '向远端仓库推送 2 个提交并创建 Pull Request。',
        payloadJson: JSON.stringify({ branch: 'fix/pr-508' }),
        evidenceJson: JSON.stringify({ summary: '本地检查已全部通过' }),
        delaySeconds: 3600,
      });
      return created.id;
    },
    { scope: accountScope, targetBotId: botId },
  );

  const readStatus = () =>
    page.evaluate(async (id) => {
      const { useBotTrust } = await new Function('return import("/src/stores/botTrust.ts")')();
      return useBotTrust.getState().vetoActions.find((item: { id: string }) => item.id === id)?.status;
    }, vetoId);

  const card = page.getByTestId('ketchup-decision-card').first();
  await expect(card).toBeVisible();
  await expect(card).toContainText('推送分支并打开 PR #508');

  // Primary button click triggers two-step confirmation bar instead of executing immediately.
  await card.getByRole('button', { name: /^核对后执行/ }).click();
  const confirmBar = card.getByTestId('ketchup-irreversible-confirm');
  await expect(confirmBar).toBeVisible();
  expect(await readStatus()).toBe('pending');

  // Cancelling closes confirm bar safely without changing status.
  await confirmBar.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirmBar).toHaveCount(0);
  expect(await readStatus()).toBe('pending');

  // Keyboard Enter on focused card also opens two-step confirm rather than executing.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await page.keyboard.press('Enter');
  await expect(confirmBar).toBeVisible();
  expect(await readStatus()).toBe('pending');

  await page.keyboard.press('Escape');
  await expect(confirmBar).toHaveCount(0);
  expect(await readStatus()).toBe('pending');

  expect(pageErrors).toEqual([]);
});

test('连续两次以 scope_too_wide 否决会弹出升级横幅并跳转护栏页展示倒金字塔、聚类与规则表', async ({ page }) => {
  const { pageErrors, accountScope, botId } = await bootPotetoButler(page);

  await page.evaluate(
    async ({ scope, targetBotId }) => {
      const load = (p: string) => new Function(`return import(${JSON.stringify(p)})`)();
      const { useBotTrust } = await load('/src/stores/botTrust.ts');

      await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'delegate_worker',
        title: '顺手重构整个导航样式',
        summary: '改动 18 个无关样式文件。',
        payloadJson: JSON.stringify({ task: 'wide-1' }),
        delaySeconds: 1800,
      });
      await useBotTrust.getState().enqueueVeto(scope, {
        botId: targetBotId,
        kind: 'delegate_worker',
        title: '批量重命名全部工具模块',
        summary: '跨 12 个目录批量重命名文件。',
        payloadJson: JSON.stringify({ task: 'wide-2' }),
        delaySeconds: 3600,
      });
    },
    { scope: accountScope, targetBotId: botId },
  );

  const cards = page.getByTestId('ketchup-decision-card');
  await expect(cards).toHaveCount(2);

  // First veto with reason tag scope_too_wide -> below threshold (no banner yet).
  await cards.first().getByRole('button', { name: /^取消安排/ }).click();
  await expect(cards.first().getByTestId('ketchup-veto-teach')).toBeVisible();
  await cards.first().getByRole('button', { name: /^改动范围太大/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('ketchup-escalation-banner')).toHaveCount(0);

  // Second veto with the same scope_too_wide tag -> hits threshold and shows escalation banner.
  await cards.first().getByRole('button', { name: /^取消安排/ }).click();
  await expect(cards.first().getByTestId('ketchup-veto-teach')).toBeVisible();
  await cards.first().getByRole('button', { name: /^改动范围太大/ }).click();
  await expect(cards).toHaveCount(0);

  const banner = page.getByTestId('ketchup-escalation-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: '查看规则', exact: true }).click();

  const harness = page.getByTestId('harness-surface');
  await expect(harness).toBeVisible();
  await expect(harness.getByRole('heading', { name: '倒金字塔防线覆盖' })).toBeVisible();
  // Verify all 5 Inverse Trust Pyramid layers are rendered.
  await expect(
    harness.locator('div.flex.flex-col.items-center > div'),
  ).toHaveCount(5);

  const cluster = harness.getByTestId('harness-cluster-scope_too_wide');
  await expect(cluster).toBeVisible();
  await expect(cluster).toContainText('改动范围太大');
  await expect(cluster).toContainText('顺手重构整个导航样式');
  await expect(cluster).toContainText('批量重命名全部工具模块');

  await expect(harness.getByRole('heading', { name: '规则 ↔ 强制检查对照表' })).toBeVisible();
  const tableRows = harness.locator('table tbody tr');
  expect(await tableRows.count()).toBeGreaterThan(0);

  expect(pageErrors).toEqual([]);
});

test('助手列表和设置直接说明处理方式，切换语言后不出现内部等级编号', async ({ page }, testInfo) => {
  const { pageErrors, botId } = await bootPotetoButler(page, { locale: 'zh-CN' });

  const zhCollabNav = page.getByRole('navigation', { name: 'AI 协作', exact: true });
  await zhCollabNav.getByRole('button', { name: /^对话$/ }).click();
  await expect(page.getByRole('region', { name: '任务', exact: true })).toBeVisible();

  const tools = page.getByTitle('常用工具', { exact: true }).filter({ visible: true });
  await tools.click();
  const tierBadges = page.getByTestId('bot-roster-tier-badge').filter({ visible: true });
  await expect(tierBadges.first()).toBeVisible();
  await expect(tierBadges.first()).toHaveText('先问再做');
  for (const [permissionMode, optimistic, label] of [
    ['readonly', false, '只看不改'], ['confirm', true, '倒计时可取消'],
    ['autonomous', false, '授权内自动处理'], ['confirm', false, '先问再做'],
  ] as const) {
    await page.evaluate(async ({ botId, permissionMode, optimistic }) => {
      const { useBotProfiles } = await new Function('return import("/src/stores/botProfiles.ts")')();
      const { useBotTrust } = await new Function('return import("/src/stores/botTrust.ts")')();
      useBotProfiles.setState({ bots: useBotProfiles.getState().bots.map((bot: { id: string }) =>
        bot.id === botId ? { ...bot, permissionMode } : bot) });
      useBotTrust.setState({ optimisticModeByBotId: { [botId]: optimistic } });
    }, { botId, permissionMode, optimistic });
    await expect(tierBadges.first()).toHaveText(label);
  }
  await page.getByRole('button', { name: '配置助手 总管家' }).first().click();
  const studio = page.getByRole('dialog', { name: '管理助手' });
  const options = studio.getByRole('group', { name: '助手什么时候需要先问你？' });
  await expect(options.getByRole('button', { pressed: true })).toContainText('先问再做');
  await options.getByRole('button', { name: /^只看不改/ }).click();
  await expect(options.getByRole('button', { pressed: true })).toContainText('只看不改');
  await options.getByRole('button', { name: /^先问再做/ }).click();
  await options.screenshot({ path: testInfo.outputPath('action-modes.png') });
  await page.screenshot({ path: testInfo.outputPath('settings.png') });
  await studio.getByRole('tab', { name: '处理方式' }).click();
  await expect(studio).toContainText('先问再做');
  await expect(studio).not.toContainText(/信任阶梯|乐观否决|信任等级|\bL[1-4]\b/);
  await page.screenshot({ path: testInfo.outputPath('permissions.png') });
  await studio.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(options.getByRole('button', { pressed: true })).toBeFocused();
  await expect(options).toBeInViewport({ ratio: 1 });
  await studio.getByRole('button', { name: '关闭', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 870 });
  await page.getByRole('button', { name: '打开任务列表', exact: true }).click();
  await tools.click();
  await page.getByRole('button', { name: '配置助手 总管家' }).first().click();
  await options.scrollIntoViewIfNeeded();
  expect(await options.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('permissions-mobile.png') });
  await studio.getByRole('button', { name: '关闭', exact: true }).click();
  await page.setViewportSize({ width: 1360, height: 840 });

  // Switch live locale to en-US and verify both Ketchup and Harness render cleanly without stray CJK.
  await page.evaluate(async () => {
    const { setLocalePreference } = await new Function('return import("/src/i18n/index.ts")')();
    setLocalePreference('en-US');
  });
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await page.getByTitle('Tools', { exact: true }).filter({ visible: true }).click();
  await expect(tierBadges.first()).toHaveText('Ask first');

  const enCollabNav = page.getByRole('navigation', { name: 'AI collaboration', exact: true });
  await enCollabNav.getByRole('button', { name: /^Ketchup/ }).click();
  await expect(page.getByTestId('ketchup-home-surface')).toBeVisible({ timeout: 20_000 });
  expect((await page.getByTestId('ketchup-home-surface').innerText())).not.toMatch(CJK_RE);
  expect((await page.locator('body').innerText()).replace(/简体中文/g, '')).not.toMatch(CJK_RE);

  await enCollabNav.getByRole('button', { name: /^Permissions/ }).click();
  await expect(page.getByTestId('harness-surface')).toBeVisible();
  await expect(page.getByTestId('harness-surface')).not.toContainText(/Trust Ladder|\bL[1-4]\b/i);
  expect((await page.getByTestId('harness-surface').innerText())).not.toMatch(CJK_RE);
  expect((await page.locator('body').innerText()).replace(/简体中文/g, '')).not.toMatch(CJK_RE);

  expect(pageErrors).toEqual([]);
});
