import assert from 'node:assert/strict';
import test from 'node:test';
import { beginButlerNavigation } from '../../apps/web/src/components/ButlerConversationHistory';
import { useCodexWorkspace } from '../../apps/web/src/stores/codexWorkspace';
import { useUI } from '../../apps/web/src/stores/ui';

test('较早的跨项目跳转不能覆盖后选的对话，退出托管后允许再次进入同一会话', async () => {
  const ui = useUI.getState();
  const workspace = useCodexWorkspace.getState();
  try {
    useUI.setState({ module: 'butler-view', butlerView: 'conversation', aiRuntimeProvider: 'pi', selectedHostedSessionKey: null });
    useCodexWorkspace.setState({ scope: 'test', workspaceRoot: 'D:/work/B' });
    const pending = beginButlerNavigation();
    const connected = Promise.resolve().then(() => pending('D:/work/B'));
    useCodexWorkspace.setState({ workspaceRoot: 'D:/work/C' });
    assert.equal(pending('D:/work/B'), false);
    beginButlerNavigation();
    useCodexWorkspace.setState({ workspaceRoot: 'D:/work/B' });
    const latest = beginButlerNavigation();
    assert.equal(await connected, false);
    assert.equal(latest('d:/work/b/'), true);

    useUI.setState({ selectedHostedSessionKey: 'hosted' });
    const hosted = beginButlerNavigation();
    useUI.setState({ selectedHostedSessionKey: null });
    assert.equal(hosted('D:/work/B'), false);
    useUI.setState({ selectedHostedSessionKey: 'hosted' });
    const reopened = beginButlerNavigation();
    assert.equal(hosted('D:/work/B'), false);
    assert.equal(reopened('D:/work/B'), true);
    useCodexWorkspace.setState({ scope: 'other' });
    assert.equal(reopened('D:/work/B'), false);
  } finally {
    useUI.setState(ui, true);
    useCodexWorkspace.setState(workspace, true);
  }
});
