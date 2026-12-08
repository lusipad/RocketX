import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repoRoot = path.resolve(import.meta.dirname, '../..');

async function findMakensis(): Promise<{ makensis: string; additionalPlugins?: string } | null> {
  if (process.platform !== 'win32') return null;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const tauriMakensis = path.join(localAppData, 'tauri', 'NSIS', 'makensis.exe');
    try {
      await access(tauriMakensis);
      const additionalPlugins = path.join(
        localAppData,
        'tauri',
        'NSIS',
        'Plugins',
        'x86-unicode',
        'additional',
      );
      await access(path.join(additionalPlugins, 'nsis_tauri_utils.dll'));
      return { makensis: tauriMakensis, additionalPlugins };
    } catch {
      // Fall through to skip when Tauri NSIS toolchain is not cached locally.
    }
  }
  return null;
}

// 升级/卸载时，NSIS 钩子必须在 Tauri CheckIfAppIsRunning（Restart Manager）之前
// 清扫安装目录与 RocketX 私有运行时目录下的进程并等待句柄释放。
// 旧版通过 nsExec 启动 powershell.exe / Get-CimInstance 且误用 `$'`（NSIS 合法转义
// 是 `$\'`），导致命令截断、泄漏 46 个栈元素、清扫失效，且无 `-InputFormat None` /
// `/TIMEOUT` 并在 `_?=$INSTDIR` 原地卸载时存在误杀 `uninstall.exe` 自身的隐患。
test('Windows 安装器使用原生 Win32 API 同步清扫私有进程并排除自身', async () => {
  const [slimHooks, fullHooks, slimConfig, fullConfig, mainRs] = await Promise.all([
    readFile(path.join(repoRoot, 'apps/desktop/src-tauri/windows/slim-installer-hooks.nsh'), 'utf8'),
    readFile(path.join(repoRoot, 'apps/desktop/src-tauri/windows/full-installer-hooks.nsh'), 'utf8'),
    readFile(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    readFile(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.full.conf.json'), 'utf8'),
    readFile(path.join(repoRoot, 'apps/desktop/src-tauri/src/main.rs'), 'utf8'),
  ]);

  for (const [name, hooks] of [
    ['slim', slimHooks],
    ['full', fullHooks],
  ] as const) {
    // 两个 hook 入口都必须插入清扫宏，抢在模板 CheckIfAppIsRunning 之前运行。
    assert.match(hooks, /!macro NSIS_HOOK_PREINSTALL\r?\n\s+!insertmacro ROCKETX_SWEEP_INSTDIR_PROCESSES/, name);
    assert.match(hooks, /!macro NSIS_HOOK_PREUNINSTALL\r?\n\s+!insertmacro ROCKETX_SWEEP_INSTDIR_PROCESSES/, name);

    const sweepMatch = hooks.match(/!macro ROCKETX_SWEEP_INSTDIR_PROCESSES([\s\S]*?)!macroend/);
    assert.ok(sweepMatch, name);
    const sweepBody = sweepMatch[1];

    // 禁止回到容易卡死的 PowerShell / WMI / nsExec 子进程与错误 `$'` 转义。
    assert.doesNotMatch(sweepBody, /powershell\.exe/i, name);
    assert.doesNotMatch(sweepBody, /Get-CimInstance|Win32_Process/i, name);
    assert.doesNotMatch(sweepBody, /nsExec::/i, name);
    assert.doesNotMatch(sweepBody, /\$'/, name);

    // 必须使用原生 Win32 枚举 + 路径前缀匹配 + 终止 + 等待，且受 10 秒总超时与轮次上限约束。
    assert.match(sweepBody, /kernel32::GetCurrentProcessId/, name);
    assert.match(sweepBody, /kernel32::CreateToolhelp32Snapshot/, name);
    assert.match(sweepBody, /kernel32::Process32FirstW/, name);
    assert.match(sweepBody, /kernel32::Process32NextW/, name);
    assert.match(sweepBody, /kernel32::OpenProcess\(i 0x1000,/, name);
    assert.match(sweepBody, /kernel32::OpenProcess\(i 0x100001,/, name);
    assert.match(sweepBody, /kernel32::QueryFullProcessImageNameW/, name);
    assert.match(sweepBody, /kernel32::CompareStringOrdinal/, name);
    assert.match(sweepBody, /kernel32::TerminateProcess/, name);
    assert.match(sweepBody, /kernel32::WaitForSingleObject/, name);
    assert.match(sweepBody, /kernel32::GetTickCount/, name);
    assert.match(sweepBody, /IntCmpU \$0 10000/, name);

    // 必须覆盖 $INSTDIR、full 私有资源目录与内置 Pi 私有 Node 目录，且防止根目录误扫。
    assert.match(sweepBody, /StrCpy \$R0 "\$INSTDIR"/, name);
    assert.match(sweepBody, /\\RocketX\\resources\\/, name);
    assert.match(sweepBody, /\\com\.lusipad\.rocketx\\pi-runtime\\/, name);
    assert.match(sweepBody, /IntCmp \$R1 4 0/, name);

    // 必须保留 rocketx.exe 映像名兜底查杀（currentUser / perMachine）。
    assert.match(sweepBody, /nsis_tauri_utils::KillProcessCurrentUser "rocketx\.exe"/, name);
    assert.match(sweepBody, /nsis_tauri_utils::KillProcess "rocketx\.exe"/, name);

    // 必须输出状态提示，且绝不能在清扫宏内 Abort（交给模板兜底）。
    assert.match(sweepBody, /DetailPrint /, name);
    assert.doesNotMatch(sweepBody, /\bAbort\b/, name);

    // Push/Pop 必须配对平衡，防止泄漏栈元素。
    const pushes = sweepBody.match(/^\s*Push\s+/gm)?.length ?? 0;
    const pops = sweepBody.match(/^\s*Pop\s+/gm)?.length ?? 0;
    // 额外 3 个 Pop：2 次 System::Alloc + 1 次 KillProcess* 返回值。
    assert.equal(pops, pushes + 3, `${name}: Push(${pushes}) / Pop(${pops}) 不平衡`);
  }

  // 两个 hooks 文件中的清扫宏必须逐字保持一致（无公共 include，靠本测试防腐烂）。
  const slimSweep = slimHooks.match(/!macro ROCKETX_SWEEP_INSTDIR_PROCESSES[\s\S]*?!macroend/)?.[0];
  const fullSweep = fullHooks.match(/!macro ROCKETX_SWEEP_INSTDIR_PROCESSES[\s\S]*?!macroend/)?.[0];
  assert.ok(slimSweep && fullSweep);
  assert.equal(slimSweep, fullSweep);

  // full 安装后置阶段优先同卷 O(1) Rename；跨卷回退 xcopy 必须带 /TIMEOUT 与 `< NUL`。
  assert.match(fullHooks, /Rename "\$\{src\}" "\$\{dst\}"/);
  assert.match(fullHooks, /Rename "\$INSTDIR\\full-resources\\dsh-runtime\.tar\.gz" "\$LOCALAPPDATA\\RocketX\\resources\.__staging\\dsh-runtime\.tar\.gz"/);
  const fullExecLines = fullHooks.match(/nsExec::ExecToLog[^\r\n]*/g) ?? [];
  assert.ok(fullExecLines.length > 0);
  for (const line of fullExecLines) {
    assert.match(line, /\/TIMEOUT=\d+/);
    assert.match(line, /< NUL/);
  }
  assert.match(fullHooks, /DetailPrint "Activating RocketX runtime resources\.\.\."/);

  // 桌面主进程退出回调在 Windows 上投递 WM_QUIT，避免 tao 0.35.3 在 Restart Manager
  // WM_ENDSESSION 后滞留消息循环导致 MSI/NSIS RmShutdown 空等超时。
  assert.match(mainRs, /PostQuitMessage\(0\)/);

  // 两套配置仍各自指向对应的 hooks 文件。
  assert.match(slimConfig, /"\.\/windows\/slim-installer-hooks\.nsh"/);
  assert.match(fullConfig, /"\.\/windows\/full-installer-hooks\.nsh"/);
});

test('Windows NSIS hooks 在本机存在 makensis 时以 /WX 零告警通过编译', async (t) => {
  const toolchain = await findMakensis();
  if (!toolchain) {
    t.skip('未在本机检测到 Tauri NSIS makensis 工具链');
    return;
  }

  const workDir = await mkdtemp(path.join(tmpdir(), 'rocketx-nsis-hooks-check-'));
  try {
    for (const hookName of ['slim-installer-hooks.nsh', 'full-installer-hooks.nsh'] as const) {
      const hookPath = path.join(repoRoot, 'apps/desktop/src-tauri/windows', hookName);
      const scriptPath = path.join(workDir, `${hookName}.nsi`);
      const outPath = path.join(workDir, `${hookName}.exe`);
      const script = [
        'Unicode true',
        '!include LogicLib.nsh',
        `!addplugindir "${toolchain.additionalPlugins}"`,
        '!define INSTALLMODE "currentUser"',
        `!include "${hookPath}"`,
        `OutFile "${outPath}"`,
        'InstallDir "$TEMP\\rocketx-nsis-compile-check"',
        'SilentInstall silent',
        'SilentUninstall silent',
        'RequestExecutionLevel user',
        'Section Install',
        '  !insertmacro NSIS_HOOK_PREINSTALL',
        '  WriteUninstaller "$INSTDIR\\uninstall.exe"',
        '  !insertmacro NSIS_HOOK_POSTINSTALL',
        'SectionEnd',
        'Section Uninstall',
        '  !insertmacro NSIS_HOOK_PREUNINSTALL',
        'SectionEnd',
        '',
      ].join('\r\n');
      await writeFile(scriptPath, script, 'utf8');
      const result = spawnSync(toolchain.makensis, ['/WX', '/V2', scriptPath], {
        encoding: 'utf8',
      });
      assert.equal(
        result.status,
        0,
        `${hookName} makensis /WX 失败:\n${result.stdout}\n${result.stderr}`,
      );
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
