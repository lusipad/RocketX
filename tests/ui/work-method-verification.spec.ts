import { expect, test } from '@playwright/test';
import { bootAuthenticated } from './support/rocket-chat-mock';

test('工作台仅在试用卡以自身证据验收后提供例行授权', async ({ page }) => {
  await bootAuthenticated(page);
  await page.evaluate(async () => {
    const load = (path: string) => new Function(`return import(${JSON.stringify(path)})`)();
    const [react, dom, { default: WorkMethodReuse }, { useWorkLedger }, methods] = await Promise.all([
      load('/node_modules/.vite/deps/react.js'), load('/node_modules/.vite/deps/react-dom_client.js'),
      load('/src/components/WorkMethodReuse.tsx'), load('/src/stores/workLedger.ts'), load('/src/agent/workMethods.ts'),
    ]);
    const ledger = useWorkLedger.getState();
    const verify = async (card: any) => {
      await ledger.addEvidence({
        todoId: card.id, sessionId: null, kind: 'test_run', title: '回放通过', summary: null,
        headSha: null, workspaceRoot: null, webUrl: null, passed: true, criterionIds: ['回放通过'],
        requirementsVersion: card.state.requirementsVersion, contentVersion: card.state.contentVersion,
      });
      await ledger.updateCard(card.id, { stage: 'done' });
    };
    const source = await ledger.createCard({
      title: '已解决的升级卡顿', goal: '核对升级结果', acceptance: ['回放通过'], projectKey: 'fixture', enroll: true,
    });
    await verify(source);
    const routine = methods.saveVerifiedWorkAsRoutine(source.id, {
      name: '安装验证', inputs: '安装包', steps: '记录退出码并回读版本', failureHandling: '保留日志',
    });
    const trial = await methods.createWorkFromSavedMethod(routine.id, '再跑一次升级', '新版本', { projectKey: 'fixture' });
    (window as any).__verifyMethodTrial = () => verify(trial);
    document.querySelector<HTMLElement>('#root')!.hidden = true;
    const host = document.createElement('main');
    document.body.append(host);
    const React = react.default ?? react;
    (dom.default ?? dom).createRoot(host).render(React.createElement(WorkMethodReuse, { workId: trial.id, projectKey: 'fixture' }));
  });
  await page.locator('main:last-child details > summary').click();
  const authorize = page.getByRole('button', { name: '授权为例行' });
  await expect(authorize).toHaveCount(0);
  await page.evaluate(() => (window as any).__verifyMethodTrial());
  await expect(authorize).toBeVisible();
  await authorize.click();
  await expect(page.getByText('已授权例行', { exact: true })).toBeVisible();
});
