import { expect, test, type Page } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

async function openBrief(page: Page) {
  await page.getByRole('navigation', { name: 'RocketX 主导航' }).getByRole('button', { name: /^管家$/ }).click();
  await expect(page.getByTestId('partner-chooser')).toBeVisible();
}

test('聊天偏好能单独修改、记住和清除，不会切换当前搭档', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
  const state = await bootAuthenticated(page);
  await openBrief(page);
  const launcher = page.getByTestId('partner-chooser');
  await expect(launcher.locator('[data-portrait="robot"]')).toBeVisible();
  await launcher.click();
  const dialog = page.getByRole('dialog', { name: '选择你的搭档' });
  const preferences = dialog.getByRole('button', { name: '聊天偏好' });
  const input = dialog.getByRole('textbox', { name: '聊天偏好' });
  await preferences.click();
  await input.fill('叫我主人。问项目时先说演示能不能照常进行。');
  await page.screenshot({ path: testInfo.outputPath('preferences.png') });
  await dialog.getByRole('button', { name: '保存偏好' }).click();
  await dialog.getByTestId('partner-option').filter({ hasText: '麦问' }).click();
  await preferences.click();
  await expect(input).toHaveValue('');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '选为搭档' }).click();
  await expect(launcher).toContainText('麦问');
  await page.reload();
  await openBrief(page);
  await launcher.click();
  await dialog.getByTestId('partner-option').filter({ hasText: '小土豆' }).click();
  await preferences.click();
  await expect(input).toHaveValue(/主人/);
  await dialog.getByRole('button', { name: '清空内容' }).click();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '取消' }).click();
  await dialog.getByRole('button', { name: '保存偏好' }).click();
  await preferences.click();
  await expect(input).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(launcher).toContainText('麦问');
  expect(state.pageErrors).toEqual([]);
});

test('English dark mode offers the six portraits, with reversible changes and no additional bots', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('rcx-theme', 'dark');
    localStorage.setItem('rocketx.butler.task-provider', 'pi');
  });
  const state = await bootAuthenticated(page);
  await openBrief(page);
  await page.evaluate(async () => {
    const { setLocalePreference } = await new Function('return import("/src/i18n/index.ts")')();
    setLocalePreference('en-US');
  });
  const launcher = page.getByTestId('partner-chooser');
  const dialog = page.getByRole('dialog', { name: 'Choose your partner' });
  await launcher.click();
  await expect(dialog.getByTestId('partner-option').locator('[data-portrait-style="clay"]')).toHaveCount(6);
  await expect(dialog.getByTestId('partner-option').filter({ hasText: 'Xiaobao' })).toBeVisible();
  await dialog.getByTestId('partner-option').filter({ hasText: 'Garry' }).click();
  await expect(dialog.getByText('10 skills', { exact: true })).toBeVisible();
  expect(await dialog.innerText()).not.toMatch(/[\u4e00-\u9fff]/u);
  await page.screenshot({ path: testInfo.outputPath('dark.png') });
  const count = await page.getByTestId('bot-roster-tier-badge').count();
  await dialog.getByRole('button', { name: 'Choose partner', exact: true }).click();
  await expect(launcher).toContainText('Garry');
  await expect(page.getByTestId('bot-roster-tier-badge')).toHaveCount(count);
  await launcher.click();
  await dialog.getByRole('button', { name: 'Create partner' }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Team');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(launcher).toContainText('Garry');
  expect(state.pageErrors).toEqual([]);
});

test('小宝沿用原头像和技能，重新打开简报后仍是当前搭档', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
  await bootAuthenticated(page);
  await openBrief(page);
  const launcher = page.getByTestId('partner-chooser');
  const dialog = page.getByRole('dialog', { name: '选择你的搭档' });
  await launcher.click();
  await dialog.getByTestId('partner-option').filter({ hasText: '小宝' }).click();
  await expect(dialog.getByRole('link', { name: 'Jim Liu · baoyu-skills' })).toBeVisible();
  await dialog.getByRole('button', { name: '选为搭档' }).click();
  await page.reload();
  await openBrief(page);
  await expect(launcher).toContainText('小宝');
  await expect(launcher.locator('[data-portrait="baoyu"]')).toBeVisible();
  await launcher.click();
  await expect(dialog.getByRole('heading', { name: '小宝', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('xiaobao.png') });
});

for (const width of [1320, 390]) {
  test(`搭档可比较、独立创建与重载、编辑、恢复默认 ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 870 });
    await page.addInitScript(() => localStorage.setItem('rocketx.butler.task-provider', 'pi'));
    const state = await bootAuthenticated(page);
    await openBrief(page);
    const launcher = page.getByTestId('partner-chooser');
    const dialog = page.getByRole('dialog', { name: '选择你的搭档' });
    await launcher.click();
    await expect(dialog.getByTestId('partner-option')).toHaveCount(6);
    await expect(dialog).not.toContainText('最小的真实检查');
    await expect(dialog.getByText(/你先准备演示/)).toBeInViewport({ ratio: 1 });
    const requirements = dialog.getByText(/Git、Bun/);
    await expect(requirements).toBeHidden();
    const portraits = dialog.getByTestId('partner-option').locator('[data-portrait-style]');
    await expect(portraits.first()).toHaveAttribute('data-portrait-style', 'clay');
    const tiles = dialog.getByRole('group', { name: '头像风格' }).locator('[data-portrait-style] > span');
    await expect(tiles).toHaveCount(4);
    const urls = await tiles.evaluateAll(elements => Promise.all(elements.map(async element => {
      const image = new Image();
      image.src = getComputedStyle(element).backgroundImage.slice(5, -2);
      await image.decode();
      return image.src;
    })));
    expect(new Set(urls).size).toBe(4);
    await page.screenshot({ path: testInfo.outputPath('partners.png') });
    await dialog.getByText('60 项技能', { exact: true }).click();
    await expect(requirements).toBeVisible();
    await dialog.getByText('60 项技能', { exact: true }).click();
    for (const style of ['gouache', 'pixel', 'anime']) {
      await dialog.getByTestId('partner-style-' + style).click();
      await expect(portraits.nth(5)).toHaveAttribute('data-portrait-style', style);
    }
    await dialog.getByTestId('partner-option').filter({ hasText: '麦问' }).click();
    await expect(dialog.getByText(/Matt Pocock/).first()).toBeVisible();
    await dialog.getByRole('button', { name: '复制并自定义' }).click();
    await expect(dialog.getByLabel('协作习惯 · SOUL')).toHaveValue(/工程教练/);
    await dialog.getByLabel('名字', { exact: true }).fill('松果');
    await dialog.getByLabel('协作习惯 · SOUL').fill('先给今天要做的事情，临期再提醒。');
    await dialog.getByRole('button', { name: '选择头像 小宝' }).click();
    await dialog.getByPlaceholder('搜索技能名称').fill('ketchup');
    await dialog.getByRole('checkbox', { name: 'ketchup', exact: true }).check();
    await page.screenshot({ path: testInfo.outputPath('editor.png') });
    await dialog.getByRole('button', { name: '保存并启用' }).click();
    await expect(launcher).toContainText('松果');
    await page.reload();
    await openBrief(page);
    await expect(launcher).toContainText('松果');
    await expect(launcher.locator('[data-portrait-style]')).toHaveAttribute('data-portrait-style', 'anime');
    await launcher.click();
    await expect(dialog.getByText('先给今天要做的事情，临期再提醒。')).toBeVisible();
    await expect(dialog.getByText('28 项技能').first()).toBeVisible();
    await dialog.getByRole('button', { name: '编辑搭档' }).click();
    await dialog.getByLabel('名字', { exact: true }).fill('松子');
    await dialog.getByRole('button', { name: '保存并启用' }).click();
    await expect(launcher).toContainText('松子');
    await launcher.click();
    await dialog.getByRole('button', { name: '删除搭档' }).click();
    await dialog.getByRole('button', { name: '确认删除' }).click();
    await expect(dialog.getByTestId('partner-option')).toHaveCount(6);
    await dialog.getByRole('button', { name: '创建搭档' }).click();
    await dialog.getByLabel('名字', { exact: true }).fill('阿禾');
    const choices = dialog.getByTestId('partner-portrait');
    await expect(choices).toHaveCount(18);
    await dialog.getByRole('button', { name: '选择头像 橘猫' }).click();
    for (const style of ['pixel', 'anime', 'gouache', 'clay']) {
      await dialog.getByTestId('partner-style-' + style).click();
      const atlas = await choices.locator('[data-portrait-style] > span').evaluateAll(nodes => nodes.map(node => {
        const css = getComputedStyle(node);
        return css.backgroundImage + css.backgroundPosition;
      }));
      expect(new Set(atlas).size).toBe(18);
      expect(atlas.every(value => value.includes('/partners/' + style))).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath('portraits.png') });
    await dialog.getByLabel('协作习惯 · SOUL').fill('保持简洁。');
    await dialog.getByRole('button', { name: '保存并启用' }).click();
    await expect(launcher).toContainText('阿禾');
    await expect(launcher.locator('[data-portrait="cat"]')).toHaveAttribute('data-portrait-style', 'clay');
    await page.reload();
    await openBrief(page);
    await expect(launcher.locator('[data-portrait="cat"]')).toHaveAttribute('data-portrait-style', 'clay');
    await launcher.click();
    await dialog.getByRole('button', { name: '恢复默认管家' }).click();
    await expect(launcher).toContainText('选择搭档');
    expect(state.pageErrors).toEqual([]);
  });
}
