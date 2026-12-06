import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { enAgent } from '../../apps/web/src/i18n/locales/en-US/agent';
import { zhAgent } from '../../apps/web/src/i18n/locales/zh-CN/agent';
import {
  buildMakeBotUiScaffold,
  buildWebhookEndpointUrl,
  DEFAULT_BOT_UI_PORT,
  isValidWebhookFieldName,
  isValidWebhookSlug,
  MAX_WEBHOOK_FIELDS,
  MAX_WEBHOOK_NAME_CHARS,
  MAX_WEBHOOK_PROMPT_CHARS,
  MAX_WEBHOOKS_PER_SCOPE,
  parseAllowedFieldsInput,
  slugifyWebhookName,
  validateWebhookCreateInput,
  WEBHOOK_FIELD_RE,
  WEBHOOK_SLUG_RE,
} from '../../apps/web/src/lib/botWebhooks';
import {
  BOT_WEBHOOKS_STORAGE_PREFIX,
  useBotWebhooks,
} from '../../apps/web/src/stores/botWebhooks';
import {
  COMPONENT_LINE_BUDGETS,
  countNonEmptyNonCommentLines,
} from '../check-architecture-boundaries.mjs';

const SCOPE_A = 'alice@https://chat-p4.example.test';
const SCOPE_B = 'bob@https://chat-p4.example.test';
const BOT_A = 'bot-release-ops';
const BOT_B = 'bot-triage-ops';

// Synthetic fixtures constructed dynamically so static credential scanners never trip.
const WH_PREFIX = ['rkx', 'wh'].join('_');
const FAKE_WH_HEX = '0123456789abcdef0123456789abcdef';
const FAKE_WH_KEY = `${WH_PREFIX}_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_UPPER = FAKE_WH_KEY.toUpperCase();
const FAKE_WH_KEY_NUL = `${WH_PREFIX}_\u0000${FAKE_WH_HEX}`;
const FAKE_WH_KEY_ZWSP = `${WH_PREFIX}\u200b_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_SHY = `r\u00adkx_wh_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_FULLWIDTH = `\uff52\uff4b\uff58_wh_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_PERCENT = `%72%6b%78_wh_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_JSON_ESC = `\\u0072kx_wh_${FAKE_WH_HEX}`;
const FAKE_WH_KEY_NEWLINE = `${WH_PREFIX}_01234567\n89abcdef01234567`;
const FAKE_WH_KEY_WRAPPED = `${WH_PREFIX}_01234567  \r\n  89abcdef01234567`;

const FAKE_SK_PART_A = ['sk', 'proj', '00001111'].join('-');
const FAKE_SK_PART_B = '2222333344445555';
const FAKE_SK_RAW = `${FAKE_SK_PART_A}${FAKE_SK_PART_B}`;
const FAKE_SK_SHY = ['s\u00adk', 'proj', '000011112222333344445555'].join('-');
const FAKE_GH_PAT = ['ghp', '0123456789abcdefABCDEF0123'].join('_');
const FAKE_BEARER_TAB = ['Bearer', 'secretToken0123456789abcd'].join('\t');

const WINDOWS_RESERVED_SLUGS = [
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
] as const;

function installMemoryLocalStorage(): { storage: Map<string, string>; restore: () => void } {
  const store = new Map<string, string>();
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: mockStorage,
  });
  return {
    storage: store,
    restore: () => {
      if (prevDesc) {
        Object.defineProperty(globalThis, 'localStorage', prevDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    },
  };
}

function resetWebhookStoreScopes(...scopes: string[]): void {
  const store = useBotWebhooks.getState();
  for (const scope of scopes) {
    store.resetForScope(scope);
  }
}

function readRepoFile(relPath: string): string {
  return readFileSync(relPath, 'utf8');
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

// ---------------------------------------------------------------------------
// 1. DP1 Pure Module: Slug & Reserved-Name Contracts
// ---------------------------------------------------------------------------

test('P4-01: isValidWebhookSlug accepts valid kebab-case slugs and rejects malformed inputs', () => {
  assert.equal(WEBHOOK_SLUG_RE.test('a'), true);
  for (const good of ['a', '0', 'deploy-trigger', 'pre-release-2', 'x'.repeat(48)]) {
    assert.equal(isValidWebhookSlug(good), true, `expected valid slug: ${good}`);
  }

  for (const bad of [
    '',
    '-leading',
    'Upper',
    'has_underscore',
    'has.dot',
    'has space',
    'a/b',
    'a\\b',
    '..',
    'foo..bar',
    'slug\n',
    'slug\u0000',
    'slug\u200b',
    ' leading',
    'trailing ',
    'x'.repeat(49),
    null,
    undefined,
    123,
    {},
  ]) {
    assert.equal(isValidWebhookSlug(bad), false, `expected invalid slug: ${String(bad)}`);
  }
});

test('P4-02: isValidWebhookSlug rejects all 22 Windows reserved device names', () => {
  for (const reserved of WINDOWS_RESERVED_SLUGS) {
    assert.equal(isValidWebhookSlug(reserved), false, `must reject reserved name: ${reserved}`);
  }
  assert.equal(isValidWebhookSlug('console'), true);
  assert.equal(isValidWebhookSlug('com10'), true);
  assert.equal(isValidWebhookSlug('lpt0'), true);
  assert.equal(isValidWebhookSlug('con-check'), true);
});

test('P4-03: slugifyWebhookName normalizes diacritics, strips control chars, and falls back safely', () => {
  assert.equal(slugifyWebhookName('Pre-Release Check!'), 'pre-release-check');
  assert.equal(slugifyWebhookName('Café Déploiement #42'), 'cafe-deploiement-42');
  assert.equal(slugifyWebhookName('  ---Hello___World---  '), 'hello-world');
  assert.equal(slugifyWebhookName('中文名称'), 'bot-trigger');
  assert.equal(slugifyWebhookName('   \u0000\u200b  '), 'bot-trigger');
  assert.equal(slugifyWebhookName('CON'), 'bot-trigger');
  assert.equal(slugifyWebhookName('Nul'), 'bot-trigger');
  assert.equal(slugifyWebhookName('COM1'), 'bot-trigger');
  assert.equal(slugifyWebhookName('LPT9'), 'bot-trigger');
  assert.equal(slugifyWebhookName(null as unknown as string), 'bot-trigger');

  const truncated = slugifyWebhookName(`${'a'.repeat(47)} bbb`);
  assert.ok(truncated.length <= 48);
  assert.equal(truncated.endsWith('-'), false);
  assert.equal(isValidWebhookSlug(truncated), true);
});

// ---------------------------------------------------------------------------
// 2. DP1 Pure Module: Allowed Field & Prototype-Pollution Guards
// ---------------------------------------------------------------------------

test('P4-04: isValidWebhookFieldName enforces regex and blocks dot-traversal and prototype-pollution keys', () => {
  assert.equal(WEBHOOK_FIELD_RE.test('action'), true);
  for (const good of ['action', 'note', 'deploy_env', 'git.sha', 'x-flag-1', 'A'.repeat(48)]) {
    assert.equal(isValidWebhookFieldName(good), true, `expected valid field: ${good}`);
  }

  for (const bad of [
    '',
    '.',
    '..',
    '__proto__',
    'constructor',
    'prototype',
    'bad field',
    'a/b',
    'a:b',
    'a$b',
    'field\n',
    'field\u0000',
    'A'.repeat(49),
    null,
    undefined,
    42,
  ]) {
    assert.equal(isValidWebhookFieldName(bad), false, `expected invalid field: ${String(bad)}`);
  }
});

test('P4-05: parseAllowedFieldsInput splits, dedupes case-sensitively, strips bad/secret tokens, and caps at 16', () => {
  const parsed = parseAllowedFieldsInput(
    `action, note\nAction\t__proto__, constructor, prototype, ., .., bad/field, ${FAKE_WH_KEY}, ${FAKE_GH_PAT}, note`,
  );
  assert.deepEqual(parsed, ['action', 'note', 'Action']);

  const many = Array.from({ length: 25 }, (_, i) => `field_${i}`).join(', ');
  const capped = parseAllowedFieldsInput(many);
  assert.equal(capped.length, MAX_WEBHOOK_FIELDS);
  assert.equal(capped[0], 'field_0');
  assert.equal(capped[15], 'field_15');
  assert.deepEqual(parseAllowedFieldsInput(''), []);
});

// ---------------------------------------------------------------------------
// 3. DP1 Pure Module: validateWebhookCreateInput & Secret Scanning
// ---------------------------------------------------------------------------

test('P4-06: validateWebhookCreateInput accepts clean input, trims, dedupes fields, and preserves multiline prompt', () => {
  const res = validateWebhookCreateInput({
    name: '  Release\tCheck\nTrigger  ',
    slug: ' release-check ',
    promptTemplate: '  Line 1\r\nLine 2  ',
    allowedFields: ['action', ' note ', 'action'],
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.deepEqual(res.value, {
    name: 'Release Check Trigger',
    slug: 'release-check',
    promptTemplate: 'Line 1\nLine 2',
    allowedFields: ['action', 'note'],
  });
});

test('P4-07: validateWebhookCreateInput enforces empty_name, invalid_slug, too_long, too_many_fields, and invalid_field', () => {
  assert.deepEqual(
    validateWebhookCreateInput({ name: '  \u200b\u0007 ', slug: 'ok-slug', promptTemplate: '', allowedFields: [] }),
    { ok: false, reason: 'empty_name' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({ name: 'OK', slug: 'nul', promptTemplate: '', allowedFields: [] }),
    { ok: false, reason: 'invalid_slug' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({ name: 'OK', slug: 'ok\u200bslug', promptTemplate: '', allowedFields: [] }),
    { ok: false, reason: 'invalid_slug' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'a'.repeat(MAX_WEBHOOK_NAME_CHARS + 1),
      slug: 'ok-slug',
      promptTemplate: '',
      allowedFields: [],
    }),
    { ok: false, reason: 'too_long' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'OK',
      slug: 'ok-slug',
      promptTemplate: 'p'.repeat(MAX_WEBHOOK_PROMPT_CHARS + 1),
      allowedFields: [],
    }),
    { ok: false, reason: 'too_long' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'OK',
      slug: 'ok-slug',
      promptTemplate: '',
      allowedFields: Array.from({ length: MAX_WEBHOOK_FIELDS + 1 }, (_, i) => `f${i}`),
    }),
    { ok: false, reason: 'too_many_fields' },
  );
  for (const badField of ['__proto__', 'constructor', 'prototype', '.', '..', 'a\u200bb', 'a\nb', 'has space']) {
    assert.deepEqual(
      validateWebhookCreateInput({
        name: 'OK',
        slug: 'ok-slug',
        promptTemplate: '',
        allowedFields: [badField],
      }),
      { ok: false, reason: 'invalid_field' },
      `expected invalid_field for ${JSON.stringify(badField)}`,
    );
  }
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'OK',
      slug: 'ok-slug',
      promptTemplate: '',
      allowedFields: 'not-an-array' as unknown as string[],
    }),
    { ok: false, reason: 'invalid_field' },
  );
});

test('P4-08: validateWebhookCreateInput blocks raw and obfuscated rkx_wh_ sender keys and generic secrets', () => {
  const obfuscatedSecrets = [
    FAKE_WH_KEY,
    FAKE_WH_KEY_UPPER,
    FAKE_WH_KEY_NUL,
    FAKE_WH_KEY_ZWSP,
    FAKE_WH_KEY_SHY,
    FAKE_WH_KEY_FULLWIDTH,
    FAKE_WH_KEY_PERCENT,
    FAKE_WH_KEY_JSON_ESC,
    FAKE_WH_KEY_NEWLINE,
    FAKE_WH_KEY_WRAPPED,
    FAKE_SK_RAW,
    FAKE_SK_SHY,
    FAKE_GH_PAT,
    FAKE_BEARER_TAB,
  ];
  for (const secret of obfuscatedSecrets) {
    const res = validateWebhookCreateInput({
      name: 'Deploy Trigger',
      slug: 'deploy-trigger',
      promptTemplate: `Use ${secret} here`,
      allowedFields: ['action'],
    });
    assert.deepEqual(
      res,
      { ok: false, reason: 'contains_secret' },
      `expected contains_secret for obfuscated secret variant (len=${secret.length})`,
    );
  }

  // Also reject secret in name and allowedFields directly
  assert.deepEqual(
    validateWebhookCreateInput({
      name: `Hook ${FAKE_WH_KEY}`,
      slug: 'deploy-trigger',
      promptTemplate: '',
      allowedFields: [],
    }),
    { ok: false, reason: 'contains_secret' },
  );
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'Deploy Trigger',
      slug: 'deploy-trigger',
      promptTemplate: '',
      allowedFields: [FAKE_WH_KEY],
    }),
    { ok: false, reason: 'contains_secret' },
  );
});

test('P4-09: validateWebhookCreateInput blocks secrets split across 2 or 3 adjacent allowedFields tokens', () => {
  // 2-token split of rkx_wh_
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'Split Two WH',
      slug: 'split-two-wh',
      promptTemplate: '',
      allowedFields: ['action', `${WH_PREFIX}_012345`, '6789abcdef012345'],
    }),
    { ok: false, reason: 'contains_secret' },
  );

  // 3-token split of rkx_wh_
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'Split Three WH',
      slug: 'split-three-wh',
      promptTemplate: '',
      allowedFields: [`${WH_PREFIX}_`, '01234567', '89abcdef01234567'],
    }),
    { ok: false, reason: 'contains_secret' },
  );

  // 2-token split of sk-proj-
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'Split Two SK',
      slug: 'split-two-sk',
      promptTemplate: '',
      allowedFields: [FAKE_SK_PART_A, FAKE_SK_PART_B],
    }),
    { ok: false, reason: 'contains_secret' },
  );

  // 3-token split of ghp_
  assert.deepEqual(
    validateWebhookCreateInput({
      name: 'Split Three GH',
      slug: 'split-three-gh',
      promptTemplate: '',
      allowedFields: ['ghp_', '0123456789abcdef', 'ABCDEF0123'],
    }),
    { ok: false, reason: 'contains_secret' },
  );
});

// ---------------------------------------------------------------------------
// 4. DP1 Pure Module: buildWebhookEndpointUrl
// ---------------------------------------------------------------------------

test('P4-10: buildWebhookEndpointUrl builds canonical routes and rejects unsafe/secret inputs', () => {
  assert.equal(
    buildWebhookEndpointUrl('http://127.0.0.1:48787', 'wh-abc123'),
    'http://127.0.0.1:48787/automations/webhook/wh-abc123',
  );
  assert.equal(
    buildWebhookEndpointUrl('https://host.tail.ts.net/proxy///', 'wh_99'),
    'https://host.tail.ts.net/proxy/automations/webhook/wh_99',
  );
  assert.equal(
    buildWebhookEndpointUrl('http://127.0.0.1:48787/automations/webhook/', 'wh-abc'),
    'http://127.0.0.1:48787/automations/webhook/wh-abc',
  );
  assert.equal(
    buildWebhookEndpointUrl('http://127.0.0.1:48787', 'wh:ns:1'),
    'http://127.0.0.1:48787/automations/webhook/wh%3Ans%3A1',
  );

  const badPairs: Array<[string | null | undefined, string]> = [
    [null, 'wh-1'],
    [undefined, 'wh-1'],
    ['', 'wh-1'],
    ['http://127.0.0.1:48787', ''],
    ['javascript:alert(1)', 'wh-1'],
    ['file:///etc/passwd', 'wh-1'],
    ['data:text/html,hi', 'wh-1'],
    ['ftp://127.0.0.1:21', 'wh-1'],
    ['http://user:pass@127.0.0.1:48787', 'wh-1'],
    ['http://127.0.0.1:48787?token=abc', 'wh-1'],
    ['http://127.0.0.1:48787#frag', 'wh-1'],
    ['http://127.0.0.1:48787\nEVIL=1', 'wh-1'],
    ['http://127.0.0.1:48787', 'wh-1\nEVIL=1'],
    ['http://127.0.0.1:48787', '../secret'],
    ['http://127.0.0.1:48787', 'wh/sub'],
    ['http://127.0.0.1:48787', 'wh\u200b1'],
    [`http://127.0.0.1:48787/${FAKE_WH_KEY}`, 'wh-1'],
    ['http://127.0.0.1:48787', FAKE_WH_KEY],
    ['http://127.0.0.1:48787/' + 'a'.repeat(2050), 'wh-1'],
  ];
  for (const [base, id] of badPairs) {
    assert.equal(
      buildWebhookEndpointUrl(base, id),
      null,
      `expected null for (${String(base)}, ${String(id)})`,
    );
  }
});

// ---------------------------------------------------------------------------
// 5. DP1 Pure Module: buildMakeBotUiScaffold (XSS, .env, zero-key, syntax)
// ---------------------------------------------------------------------------

test('P4-11: buildMakeBotUiScaffold escapes HTML tags, </script>, <!--, quotes, and line separators in indexHtml', () => {
  const hostileName = `Bot </script><img src=x onerror="alert('xss')">&<!--`;
  const scaffold = buildMakeBotUiScaffold({
    name: hostileName,
    slug: 'not valid/slug\nprocess.exit(0)//',
    endpointUrl: 'http://127.0.0.1:48787/automations/webhook/wh-safe1',
    allowedFields: ['action', 'note', '__proto__', 'bad field'],
    buttons: [
      {
        id: 'dup',
        label: `</script><script>alert(1)</script> "quote" 'sq' & <!-- \u2028\u2029`,
        action: `run</script>`,
        description: `<b>bold</b> & </SCRIPT>`,
        confirm: true,
      },
      {
        id: 'dup',
        label: 'Second button',
        action: 'status',
      },
      {
        id: 'leak',
        label: `Never emit ${FAKE_WH_KEY}`,
        action: 'leak',
      },
    ],
  });

  // Exactly one opening <script> and one closing </script> in the entire HTML page.
  const openScripts = scaffold.indexHtml.match(/<script\b/gi) ?? [];
  const closeScripts = scaffold.indexHtml.match(/<\/script>/gi) ?? [];
  assert.equal(openScripts.length, 1);
  assert.equal(closeScripts.length, 1);

  // Raw unescaped HTML breakout tags must not appear anywhere.
  assert.equal(scaffold.indexHtml.includes('<img src=x'), false);
  assert.equal(scaffold.indexHtml.includes('<b>bold</b>'), false);
  assert.equal(scaffold.indexHtml.includes('<!--'), false);
  assert.equal(scaffold.indexHtml.includes('\u2028'), false);
  assert.equal(scaffold.indexHtml.includes('\u2029'), false);
  assert.equal(scaffold.indexHtml.includes('innerHTML'), false);
  assert.equal(scaffold.indexHtml.includes('__proto__'), false);

  // Escaped JSON sequences appear inside inline script, secret button was dropped, duplicate id got suffixed.
  assert.match(scaffold.indexHtml, /\\u003c\/script\\u003e/);
  assert.equal(scaffold.indexHtml.includes(FAKE_WH_KEY), false);
  assert.equal(scaffold.indexHtml.includes('"dup-2"'), true);

  // Hostile slug fell back to safe kebab-case derived from name; cannot break out of server.mjs comment line.
  const firstCommentLine = scaffold.serverMjs.split('\n')[0];
  assert.equal(firstCommentLine.includes('process.exit'), false);
  assert.match(firstCommentLine, /^\/\/ Zero-dependency local proxy for RocketX webhook "[a-z0-9-]+"\.$/);

  // Inline <script> body itself must parse cleanly with Node syntax checker.
  const scriptMatch = scaffold.indexHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'expected inline <script> block');
  const checkInline = spawnSync(process.execPath, ['--check'], {
    input: scriptMatch[1],
    encoding: 'utf8',
  });
  assert.equal(
    checkInline.status,
    0,
    `inline script failed syntax check: ${checkInline.stderr}`,
  );
});

test('P4-12: buildMakeBotUiScaffold rejects newlines, shell expansion chars, credentials, query, and secrets in .env.example', () => {
  const placeholderUrls = [
    'http://127.0.0.1:48787/automations/webhook/wh-1\nROCKETX_WEBHOOK_KEY=pwned',
    'http://127.0.0.1:48787/automations/webhook/wh-1\r\nEVIL=1',
    'http://127.0.0.1:48787/automations/webhook/wh-1$(whoami)',
    'http://127.0.0.1:48787/automations/webhook/wh-1${HOME}',
    "http://127.0.0.1:48787/automations/webhook/'quoted'",
    'http://user:pass@127.0.0.1:48787/automations/webhook/wh-1',
    'http://127.0.0.1:48787/automations/webhook/wh-1?key=abc',
    'http://127.0.0.1:48787/automations/webhook/wh-1#frag',
    'javascript:alert(1)',
    `http://127.0.0.1:48787/automations/webhook/${FAKE_WH_KEY}`,
    `http://127.0.0.1:48787/automations/webhook/${FAKE_SK_RAW}`,
    'http://127.0.0.1:48787/automations/webhook/wh\u20281',
  ];

  for (const url of placeholderUrls) {
    const { envExample } = buildMakeBotUiScaffold({
      name: 'Safe Bot',
      slug: 'safe-bot',
      endpointUrl: url,
      allowedFields: ['action'],
    });
    const lines = envExample.trimEnd().split('\n');
    assert.equal(lines.length, 3, `envExample must always have exactly 3 lines for: ${url}`);
    assert.equal(lines[0], 'ROCKETX_WEBHOOK_URL=<paste-webhook-url-from-rocketx>');
    assert.equal(lines[1], 'ROCKETX_WEBHOOK_KEY=<paste-once-from-rocketx>');
    assert.equal(lines[2], `PORT=${DEFAULT_BOT_UI_PORT}`);
    assert.equal(envExample.includes(FAKE_WH_KEY), false);
    assert.equal(envExample.includes(FAKE_SK_RAW), false);
  }

  // Characters normalized/percent-encoded by WHATWG URL must never appear unescaped in .env.example
  for (const url of [
    'http://127.0.0.1:48787/automations/webhook/wh-1`id`',
    'http://127.0.0.1:48787/automations/webhook/"quoted"',
    'http://127.0.0.1:48787/automations/webhook/a\\b',
  ]) {
    const { envExample } = buildMakeBotUiScaffold({
      name: 'Safe Bot',
      slug: 'safe-bot',
      endpointUrl: url,
      allowedFields: ['action'],
    });
    const lines = envExample.trimEnd().split('\n');
    assert.equal(lines.length, 3);
    assert.doesNotMatch(lines[0], /[`"$'\\\s]/);
  }
});

test('P4-13: buildMakeBotUiScaffold produces zero-key HTML, hardened server.mjs (0.0.0.0, 8s timeout, 1 try, redirect:error), and valid ESM syntax', () => {
  const scaffold = buildMakeBotUiScaffold({
    name: `Deploy ${FAKE_SK_RAW}`, // secret name must fall back to default
    slug: 'deploy-prod',
    endpointUrl: 'http://127.0.0.1:48787/automations/webhook/wh-prod1',
    allowedFields: ['action'],
    port: 99999, // clamps to 65535
  });

  // Zero secret material in all 4 outputs
  for (const [label, content] of Object.entries(scaffold)) {
    assert.equal(content.includes(FAKE_SK_RAW), false, `${label} leaked synthetic sk key`);
    assert.equal(/\brkx_wh_[A-Za-z0-9_-]{8,}\b/i.test(content), false, `${label} contains rkx_wh_ key`);
  }

  // indexHtml talks only to same-origin /api/trigger and never mentions auth headers or webhook URL/key
  assert.match(scaffold.indexHtml, /fetch\('\/api\/trigger'/);
  assert.equal(scaffold.indexHtml.includes('ROCKETX_WEBHOOK_KEY'), false);
  assert.equal(scaffold.indexHtml.includes('Authorization'), false);
  assert.equal(scaffold.indexHtml.includes('X-Automation-Key'), false);
  assert.equal(scaffold.indexHtml.includes('wh-prod1'), false);
  // Note field omitted because allowedFields is ['action'] (no 'note')
  assert.equal(scaffold.indexHtml.includes('id="note-input"'), false);

  // serverMjs hardening contracts
  assert.match(scaffold.serverMjs, /const BIND_HOST = '0\.0\.0\.0';/);
  assert.match(scaffold.serverMjs, /const DEFAULT_PORT = 65535;/);
  assert.match(scaffold.serverMjs, /const FORWARD_TIMEOUT_MS = 8000;/);
  assert.match(scaffold.serverMjs, /signal:\s*AbortSignal\.timeout\(FORWARD_TIMEOUT_MS\)/);
  assert.match(scaffold.serverMjs, /redirect:\s*'error'/);
  assert.match(scaffold.serverMjs, /mode:\s*0o600/);
  assert.match(scaffold.serverMjs, /'X-Frame-Options':\s*'DENY'/);
  assert.match(scaffold.serverMjs, /'Cache-Control':\s*'no-store'/);
  assert.match(scaffold.serverMjs, /'X-Content-Type-Options':\s*'nosniff'/);
  assert.equal((scaffold.serverMjs.match(/\bfetch\(/g) ?? []).length, 1, 'server.mjs must do 1 try with no retry');
  // Never log WEBHOOK_KEY runtime value (only static env-var-name guidance is allowed)
  assert.doesNotMatch(scaffold.serverMjs, /console\.(log|error|warn)\([^)]*(?<!ROCKETX_)WEBHOOK_KEY/);
  assert.doesNotMatch(scaffold.serverMjs, /appendFailedEvent\(\{[^}]*WEBHOOK_KEY/);

  // Real Node ESM syntax check
  const checkEsm = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: scaffold.serverMjs,
    encoding: 'utf8',
  });
  assert.equal(checkEsm.status, 0, `server.mjs failed Node ESM syntax check: ${checkEsm.stderr}`);

  // Also check port lower bound clamping (< 1024 -> 1024) and NaN -> DEFAULT_BOT_UI_PORT
  const lowPort = buildMakeBotUiScaffold({
    name: 'Low',
    slug: 'low',
    endpointUrl: '',
    allowedFields: [],
    port: 80,
  });
  assert.match(lowPort.serverMjs, /const DEFAULT_PORT = 1024;/);
  assert.match(lowPort.indexHtml, /id="note-input"/);

  const nanPort = buildMakeBotUiScaffold({
    name: 'NaN',
    slug: 'nan-port',
    endpointUrl: '',
    allowedFields: [],
    port: Number.NaN,
  });
  assert.match(nanPort.envExample, new RegExp(`PORT=${DEFAULT_BOT_UI_PORT}$`, 'm'));
});

// ---------------------------------------------------------------------------
// 6. DP4 Zustand Store (`useBotWebhooks`): Zero-Plaintext, Scope Isolation, CRUD
// ---------------------------------------------------------------------------

test('P4-14: useBotWebhooks NEVER persists senderKeyOnce to localStorage or store state on create or rotate', async () => {
  const { storage, restore } = installMemoryLocalStorage();
  try {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    useBotWebhooks.getState().hydrate(SCOPE_A, true);

    const created = await useBotWebhooks.getState().createWebhook(SCOPE_A, {
      botId: BOT_A,
      name: 'Release Check',
      slug: 'release-check',
      promptTemplate: 'Run smoke tests.',
      allowedFields: ['action', 'note'],
    });

    assert.match(created.senderKeyOnce, /^rkx_wh_[0-9a-f]{64}$/);
    assert.equal(created.record.maskedKeyPreview, `••••${created.senderKeyOnce.slice(-4)}`);
    assert.equal('senderKeyOnce' in (created.record as unknown as Record<string, unknown>), false);

    // Check serialized localStorage + Zustand store state contain ZERO plaintext key
    const storageDumpAfterCreate = JSON.stringify([...storage.entries()]);
    const stateDumpAfterCreate = JSON.stringify(useBotWebhooks.getState());
    assert.equal(storageDumpAfterCreate.includes(created.senderKeyOnce), false);
    assert.equal(storageDumpAfterCreate.includes(created.senderKeyOnce.slice(7)), false);
    assert.equal(storageDumpAfterCreate.includes('senderKeyOnce'), false);
    assert.equal(stateDumpAfterCreate.includes(created.senderKeyOnce), false);
    assert.equal(stateDumpAfterCreate.includes(created.senderKeyOnce.slice(7)), false);
    assert.equal(stateDumpAfterCreate.includes('senderKeyOnce'), false);

    // Rotate key: new key differs, masked preview updates, still ZERO plaintext persisted
    const rotated = await useBotWebhooks.getState().rotateWebhookKey(SCOPE_A, created.record.id);
    assert.match(rotated.senderKeyOnce, /^rkx_wh_[0-9a-f]{64}$/);
    assert.notEqual(rotated.senderKeyOnce, created.senderKeyOnce);
    assert.notEqual(rotated.record.maskedKeyPreview, created.record.maskedKeyPreview);
    assert.equal(rotated.record.maskedKeyPreview, `••••${rotated.senderKeyOnce.slice(-4)}`);

    const storageDumpAfterRotate = JSON.stringify([...storage.entries()]);
    const stateDumpAfterRotate = JSON.stringify(useBotWebhooks.getState());
    assert.equal(storageDumpAfterRotate.includes(rotated.senderKeyOnce), false);
    assert.equal(storageDumpAfterRotate.includes(created.senderKeyOnce), false);
    assert.equal(stateDumpAfterRotate.includes(rotated.senderKeyOnce), false);
    assert.equal(stateDumpAfterRotate.includes(created.senderKeyOnce), false);
  } finally {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    restore();
  }
});

test('P4-15: useBotWebhooks rehydration sanitizes poisoned localStorage entries (drops secrets, cross-scope, extra key fields, proto fields)', () => {
  const { storage, restore } = installMemoryLocalStorage();
  try {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    const keyA = `${BOT_WEBHOOKS_STORAGE_PREFIX}:${encodeURIComponent(SCOPE_A)}`;
    storage.set(
      keyA,
      JSON.stringify({
        webhooks: [
          {
            id: 'wh-valid',
            accountScope: SCOPE_A,
            botId: BOT_A,
            name: 'Valid Hook',
            slug: 'valid-hook',
            promptTemplate: 'Safe template',
            allowedFields: ['action', '__proto__', 'constructor', 'prototype', '..', 'note'],
            maskedKeyPreview: '••••abcd',
            senderKeyOnce: FAKE_WH_KEY,
            saltHex: 'deadbeef',
            keyHashHex: 'cafebabe',
            enabled: true,
            createdAt: 1000,
            updatedAt: 1000,
            lastTriggeredAt: null,
            lastProbedAt: null,
            triggerCount: 2,
          },
          {
            id: 'wh-cross-scope',
            accountScope: SCOPE_B,
            botId: BOT_B,
            name: 'Foreign Hook',
            slug: 'foreign-hook',
            promptTemplate: '',
            allowedFields: [],
            maskedKeyPreview: '••••1111',
            enabled: true,
            createdAt: 1001,
            updatedAt: 1001,
          },
          {
            id: 'wh-secret-prompt',
            accountScope: SCOPE_A,
            botId: BOT_A,
            name: 'Leaky Hook',
            slug: 'leaky-hook',
            promptTemplate: `Use ${FAKE_WH_KEY}`,
            allowedFields: [],
            maskedKeyPreview: '••••2222',
            enabled: true,
            createdAt: 1002,
            updatedAt: 1002,
          },
          {
            id: 'wh-secret-preview',
            accountScope: SCOPE_A,
            botId: BOT_A,
            name: 'Raw Preview',
            slug: 'raw-preview',
            promptTemplate: '',
            allowedFields: [],
            maskedKeyPreview: 'rkx_wh_short',
            enabled: true,
            createdAt: 1003,
            updatedAt: 1003,
          },
          {
            id: 'wh-reserved-slug',
            accountScope: SCOPE_A,
            botId: BOT_A,
            name: 'Reserved',
            slug: 'con',
            promptTemplate: '',
            allowedFields: [],
            maskedKeyPreview: '••••3333',
            enabled: true,
            createdAt: 1004,
            updatedAt: 1004,
          },
        ],
      }),
    );

    useBotWebhooks.getState().hydrate(SCOPE_A, true);
    const { webhooks } = useBotWebhooks.getState();
    assert.equal(webhooks.length, 1);
    assert.equal(webhooks[0].id, 'wh-valid');
    assert.deepEqual(webhooks[0].allowedFields, ['action', 'note']);
    const rawKeys = Object.keys(webhooks[0]);
    assert.equal(rawKeys.includes('senderKeyOnce'), false);
    assert.equal(rawKeys.includes('saltHex'), false);
    assert.equal(rawKeys.includes('keyHashHex'), false);
  } finally {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    restore();
  }
});

test('P4-16: useBotWebhooks enforces strict cross-scope isolation for slug uniqueness, CRUD, refresh, and reset', async () => {
  const { restore } = installMemoryLocalStorage();
  try {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    useBotWebhooks.getState().hydrate(SCOPE_A, true);

    const a = await useBotWebhooks.getState().createWebhook(SCOPE_A, {
      botId: BOT_A,
      name: 'Alpha Hook',
      slug: 'shared-slug',
      promptTemplate: '',
      allowedFields: ['action'],
    });

    // Duplicate slug inside same scope fails
    await assert.rejects(
      () =>
        useBotWebhooks.getState().createWebhook(SCOPE_A, {
          botId: BOT_B,
          name: 'Dup Hook',
          slug: 'shared-slug',
          promptTemplate: '',
          allowedFields: [],
        }),
      /duplicate_slug/,
    );

    // Same slug inside Scope B succeeds AND does NOT overwrite active Scope A state
    const b = await useBotWebhooks.getState().createWebhook(SCOPE_B, {
      botId: BOT_B,
      name: 'Beta Hook',
      slug: 'shared-slug',
      promptTemplate: '',
      allowedFields: [],
    });
    assert.notEqual(a.record.id, b.record.id);
    assert.equal(useBotWebhooks.getState().accountScope, SCOPE_A);
    assert.deepEqual(
      useBotWebhooks.getState().webhooks.map((w) => w.id),
      [a.record.id],
    );

    // Cross-scope toggle / rotate / probe / delete rejected or returns false
    await assert.rejects(
      () => useBotWebhooks.getState().setWebhookEnabled(SCOPE_B, a.record.id, false),
      /webhook_not_found/,
    );
    await assert.rejects(
      () => useBotWebhooks.getState().rotateWebhookKey(SCOPE_B, a.record.id),
      /webhook_not_found/,
    );
    await assert.rejects(
      () => useBotWebhooks.getState().probeWebhook(SCOPE_B, a.record.id),
      /webhook_not_found/,
    );
    assert.equal(await useBotWebhooks.getState().deleteWebhook(SCOPE_B, a.record.id), false);

    // Resetting Scope B preserves Scope A
    useBotWebhooks.getState().resetForScope(SCOPE_B);
    assert.equal(useBotWebhooks.getState().accountScope, SCOPE_A);
    assert.equal(useBotWebhooks.getState().webhooks.length, 1);

    const rowsB = await useBotWebhooks.getState().refreshWebhooks(SCOPE_B);
    assert.deepEqual(rowsB, []);
    // Active store still displays Scope A
    assert.equal(useBotWebhooks.getState().accountScope, SCOPE_A);
    assert.equal(useBotWebhooks.getState().webhooks.length, 1);
  } finally {
    resetWebhookStoreScopes(SCOPE_A, SCOPE_B);
    restore();
  }
});

test('P4-17: useBotWebhooks supports enable/pause, harmless probe without triggerCount bump, bot filter, and delete', async () => {
  const { restore } = installMemoryLocalStorage();
  try {
    resetWebhookStoreScopes(SCOPE_A);
    useBotWebhooks.getState().hydrate(SCOPE_A, true);

    const h1 = await useBotWebhooks.getState().createWebhook(SCOPE_A, {
      botId: BOT_A,
      name: 'Hook 1',
      slug: 'hook-1',
      promptTemplate: '',
      allowedFields: ['action'],
    });
    const h2 = await useBotWebhooks.getState().createWebhook(SCOPE_A, {
      botId: BOT_B,
      name: 'Hook 2',
      slug: 'hook-2',
      promptTemplate: '',
      allowedFields: [],
    });

    assert.equal(useBotWebhooks.getState().serverStatus.activeWebhookCount, 2);
    const botAOnly = await useBotWebhooks.getState().refreshWebhooks(SCOPE_A, BOT_A);
    assert.deepEqual(
      botAOnly.map((w) => w.id),
      [h1.record.id],
    );

    // Probe enabled webhook updates lastProbedAt but leaves triggerCount at 0
    const probeOk = await useBotWebhooks.getState().probeWebhook(SCOPE_A, h1.record.id);
    assert.equal(probeOk.ok, true);
    const afterProbe = useBotWebhooks.getState().webhooks.find((w) => w.id === h1.record.id)!;
    assert.equal(afterProbe.lastProbedAt, probeOk.probedAt);
    assert.equal(afterProbe.lastTriggeredAt, null);
    assert.equal(afterProbe.triggerCount, 0);

    // Pause webhook -> activeWebhookCount drops to 1 and probe returns ok:false webhook_disabled
    const paused = await useBotWebhooks.getState().setWebhookEnabled(SCOPE_A, h1.record.id, false);
    assert.equal(paused.enabled, false);
    assert.equal(useBotWebhooks.getState().serverStatus.activeWebhookCount, 1);

    const probeDisabled = await useBotWebhooks.getState().probeWebhook(SCOPE_A, h1.record.id);
    assert.equal(probeDisabled.ok, false);
    assert.equal(probeDisabled.message, 'webhook_disabled');
    assert.equal(
      useBotWebhooks.getState().webhooks.find((w) => w.id === h1.record.id)!.lastProbedAt,
      probeOk.probedAt,
    );

    // Delete both webhooks
    assert.equal(await useBotWebhooks.getState().deleteWebhook(SCOPE_A, h2.record.id), true);
    assert.equal(useBotWebhooks.getState().serverStatus.activeWebhookCount, 0);
    assert.equal(await useBotWebhooks.getState().deleteWebhook(SCOPE_A, h2.record.id), false);
    assert.equal(await useBotWebhooks.getState().deleteWebhook(SCOPE_A, h1.record.id), true);
    assert.equal(useBotWebhooks.getState().webhooks.length, 0);
  } finally {
    resetWebhookStoreScopes(SCOPE_A);
    restore();
  }
});

test('P4-18: useBotWebhooks enforces 32-webhook cap, secret rejection, and configureServer port/bindMode validation', async () => {
  const { storage, restore } = installMemoryLocalStorage();
  try {
    resetWebhookStoreScopes(SCOPE_A);
    useBotWebhooks.getState().hydrate(SCOPE_A, true);

    // Secret rejection must not persist anything
    await assert.rejects(
      () =>
        useBotWebhooks.getState().createWebhook(SCOPE_A, {
          botId: BOT_A,
          name: 'Secret',
          slug: 'secret-hook',
          promptTemplate: '',
          allowedFields: [`${WH_PREFIX}_012345`, '6789abcdef012345'],
        }),
      /contains_secret/,
    );
    assert.equal(storage.size, 0);

    // Invalid configureServer inputs
    await assert.rejects(
      () =>
        useBotWebhooks.getState().configureServer({
          enabled: true,
          bindMode: 'public' as 'loopback',
        }),
      /invalid_bind_mode/,
    );
    for (const badPort of [80, 443, 1023, 65536, -1, 12.5, Number.NaN]) {
      await assert.rejects(
        () =>
          useBotWebhooks.getState().configureServer({
            enabled: true,
            preferredPort: badPort,
          }),
        /invalid_port/,
        `expected invalid_port for ${badPort}`,
      );
    }

    const started = await useBotWebhooks.getState().configureServer({
      enabled: true,
      bindMode: 'loopback',
      preferredPort: 49123,
    });
    assert.equal(started.running, true);
    assert.equal(started.bindMode, 'loopback');
    assert.equal(started.port, 49123);
    assert.equal(started.baseUrl, 'http://127.0.0.1:49123');

    const stopped = await useBotWebhooks.getState().configureServer({ enabled: false });
    assert.equal(stopped.running, false);
    assert.equal(stopped.port, null);
    assert.equal(stopped.baseUrl, null);

    // 32 webhooks per scope cap
    for (let i = 0; i < MAX_WEBHOOKS_PER_SCOPE; i += 1) {
      await useBotWebhooks.getState().createWebhook(SCOPE_A, {
        botId: BOT_A,
        name: `Hook ${i}`,
        slug: `hook-${i}`,
        promptTemplate: '',
        allowedFields: [],
      });
    }
    assert.equal(useBotWebhooks.getState().webhooks.length, MAX_WEBHOOKS_PER_SCOPE);
    await assert.rejects(
      () =>
        useBotWebhooks.getState().createWebhook(SCOPE_A, {
          botId: BOT_A,
          name: 'Overflow',
          slug: 'overflow',
          promptTemplate: '',
          allowedFields: [],
        }),
      /max_webhooks_reached/,
    );
  } finally {
    resetWebhookStoreScopes(SCOPE_A);
    restore();
  }
});

// ---------------------------------------------------------------------------
// 7. Single-Owner Cleanup: ButlerConversation, ButlerPage, KetchupConversationBanner
// ---------------------------------------------------------------------------

test('P4-19: ButlerConversation.tsx removes legacy triple banners, mounts KetchupConversationBanner, and stays <= 1780 code lines', () => {
  const conv = readRepoFile('apps/web/src/components/ButlerConversation.tsx');

  assert.doesNotMatch(conv, /BotUpNextStrip/);
  assert.doesNotMatch(conv, /ButlerAwayDigestCard/);
  assert.doesNotMatch(conv, /ButlerProactiveInsightNotice/);
  assert.doesNotMatch(conv, /unreadProactiveInsights/);
  assert.match(conv, /import KetchupConversationBanner from '\.\/KetchupConversationBanner';/);
  assert.match(conv, /<KetchupConversationBanner accountScope=\{botAccountScope\} \/>/);

  const codeLines = countNonEmptyNonCommentLines(conv);
  const budget = COMPONENT_LINE_BUDGETS.get('components/ButlerConversation.tsx');
  assert.equal(budget, 1780);
  assert.ok(
    codeLines <= 1780,
    `ButlerConversation.tsx code lines (${codeLines}) exceeded 1780 budget`,
  );
});

test('P4-20: ButlerPage.tsx replaces ButlerAwayDigestCard with KetchupConversationBanner in aiRuntimeProvider === none fallback', () => {
  const page = readRepoFile('apps/web/src/pages/ButlerPage.tsx');

  assert.doesNotMatch(page, /ButlerAwayDigestCard/);
  assert.doesNotMatch(page, /BotUpNextStrip/);
  assert.doesNotMatch(page, /ButlerProactiveInsightNotice/);
  assert.match(page, /import KetchupConversationBanner from '\.\/components\/KetchupConversationBanner';|import KetchupConversationBanner from '\.\.\/components\/KetchupConversationBanner';/);
  assert.match(page, /<KetchupConversationBanner accountScope=\{scope\} \/>/);
});

test('P4-21: KetchupConversationBanner.tsx stays zero-DOM when empty, opens canonical Ketchup view, and isolates accountScope', () => {
  const banner = readRepoFile('apps/web/src/components/KetchupConversationBanner.tsx');

  assert.match(banner, /if \(pendingCount === 0\) return null;/);
  assert.match(banner, /data-testid="ketchup-conversation-banner"/);
  assert.match(banner, /data-testid="ketchup-conversation-banner-open"/);
  assert.match(banner, /useUI\.getState\(\)\.openButlerKetchup\(\)/);
  assert.match(banner, /botProfilesScope === normalizedScope/);
  assert.match(banner, /botTrustScope === normalizedScope/);
  assert.match(banner, /lookAroundScope === normalizedScope/);
  assert.match(banner, /cognitionScope === normalizedScope/);
  assert.doesNotMatch(banner, /text-\[\d+px\]/);
  assert.doesNotMatch(banner, /toast\.error/);
});

// ---------------------------------------------------------------------------
// 8. UI Security Hygiene, Wiring, DSM Registration, i18n, and Rust Invariants
// ---------------------------------------------------------------------------

test('P4-22: HarnessWebhookSection.tsx isolates volatile onceKey, masks by default, uses safe toast.error, and passes typography rules', () => {
  const src = readRepoFile('apps/web/src/components/HarnessWebhookSection.tsx');
  const harnessSurface = readRepoFile('apps/web/src/components/HarnessSurface.tsx');

  // Mounted in HarnessSurface
  assert.match(harnessSurface, /import HarnessWebhookSection from '\.\/HarnessWebhookSection';/);
  assert.match(harnessSurface, /<HarnessWebhookSection\b/);

  // Volatile onceKey lifecycle: never in storage, never in data-* or title, masked by default, wiped on unmount/scope/bot/delete
  assert.doesNotMatch(src, /\blocalStorage\b|\bsessionStorage\b/);
  assert.doesNotMatch(src, /data-[a-z-]+\s*=\s*\{[^}]*onceKey/);
  assert.doesNotMatch(src, /title\s*=\s*\{[^}]*onceKey/);
  assert.match(src, /useState<VolatileOnceKey \| null>\(null\)/);
  assert.match(src, /useState\(false\);/);
  assert.match(src, /\{onceKeyVisible \? onceKey\.key : MASKED_ONCE_KEY\}/);
  assert.match(src, /setOnceKey\(\(prev\) => \(prev\?\.webhookId === rec\.id \? null : prev\)\)/);
  assert.match(src, /\[normalizedScope, normalizedBotId, hydrate, runDesktopRefresh, clearCopiedTimer\]/);
  assert.match(src, /blockIfSecret:\s*true/);
  assert.doesNotMatch(src, /window\.confirm\(/);

  // Every toast.error call must pass null as first argument (zero raw unredacted error text)
  const toastErrorLines = src
    .split(/\r?\n/)
    .map((line, idx) => [idx + 1, line] as const)
    .filter(([, line]) => /toast\.error\(/.test(line));
  assert.ok(toastErrorLines.length >= 10, 'expected localized toast.error calls');
  for (const [lineNo, line] of toastErrorLines) {
    assert.match(
      line,
      /toast\.error\(null,\s*tRef\.current\(/,
      `HarnessWebhookSection.tsx:${lineNo} must pass null + localized key to toast.error`,
    );
  }

  // Zero arbitrary text-[Npx]; text-2xs strictly confined to pills / kbd / micro counters
  assert.doesNotMatch(src, /text-\[\d+px\]/);
  const text2xsLines = src
    .split(/\r?\n/)
    .map((line, idx) => [idx + 1, line] as const)
    .filter(([, line]) => /\btext-2xs\b/.test(line));
  for (const [lineNo, line] of text2xsLines) {
    assert.match(
      line,
      /(rounded-full|<kbd|min-w-4|h-4 )/,
      `HarnessWebhookSection.tsx:${lineNo} uses text-2xs outside badge/kbd/counter`,
    );
  }
});

test('P4-23: Phase 4 i18n keys have full zh-CN/en-US parity, zero forbidden zh jargon, and zero stray CJK in en-US', () => {
  const phase4Keys = Object.keys(zhAgent).filter(
    (k) =>
      k.startsWith('agent.ketchup.conversationPill.') ||
      k.startsWith('agent.harness.localTrigger.'),
  );
  assert.ok(phase4Keys.length >= 100, `expected >=100 Phase 4 i18n keys, got ${phase4Keys.length}`);

  const forbiddenZhJargon = /(payload|dispatch|token|schema|daemon|webhook|cron|sqlite)/i;
  const cjkRe = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

  for (const key of phase4Keys) {
    const zhVal = zhAgent[key as keyof typeof zhAgent];
    const enVal = enAgent[key as keyof typeof enAgent];
    assert.equal(typeof zhVal, 'string', `missing zh-CN value for ${key}`);
    assert.equal(typeof enVal, 'string', `missing en-US value for ${key}`);
    assert.ok(zhVal.trim().length > 0, `empty zh-CN value for ${key}`);
    assert.ok(enVal.trim().length > 0, `empty en-US value for ${key}`);
    assert.deepEqual(
      extractPlaceholders(zhVal),
      extractPlaceholders(enVal),
      `placeholder mismatch on i18n key ${key}`,
    );
    assert.equal(
      forbiddenZhJargon.test(zhVal),
      false,
      `forbidden jargon in zh-CN key ${key}: ${zhVal}`,
    );
    assert.equal(cjkRe.test(enVal), false, `stray CJK in en-US key ${key}: ${enVal}`);
  }
});

test('P4-24: Tauri main.rs, desktopCommands.ts, DSM boundary registry, and Rust bot_webhook.rs security invariants stay wired', () => {
  const mainRs = readRepoFile('apps/desktop/src-tauri/src/main.rs');
  const desktopCmds = readRepoFile('apps/web/src/platform/desktopCommands.ts');
  const boundaries = readRepoFile('scripts/check-architecture-boundaries.mjs');
  const botWebhookRs = readRepoFile('apps/desktop/src-tauri/src/bot_webhook.rs');

  const commands = [
    'butler_bot_webhook_server_status',
    'butler_bot_webhook_server_configure',
    'butler_bot_webhook_list',
    'butler_bot_webhook_create',
    'butler_bot_webhook_set_enabled',
    'butler_bot_webhook_rotate_key',
    'butler_bot_webhook_delete',
    'butler_bot_webhook_probe',
  ];
  assert.match(mainRs, /^mod bot_webhook;/m);
  assert.match(mainRs, /\.manage\(bot_webhook::BotWebhookServerState::default\(\)\)/);
  assert.match(mainRs, /bot_webhook::shutdown_webhook_server\(app\);/);
  for (const cmd of commands) {
    assert.match(mainRs, new RegExp(`bot_webhook::${cmd}\\b`), `missing ${cmd} in main.rs`);
    assert.match(desktopCmds, new RegExp(`'${cmd}'`), `missing ${cmd} in desktopCommands.ts`);
  }

  // DSM DP1 + DP4 registration
  assert.match(boundaries, /'lib\/botWebhooks\.ts'/);
  assert.match(boundaries, /'stores\/botWebhooks\.ts'/);

  // Rust non-test code must contain zero .unwrap() / .expect() / panic! / println! / dbg!
  const testModIdx = botWebhookRs.indexOf('#[cfg(test)]');
  assert.ok(testModIdx > 0, 'expected #[cfg(test)] module in bot_webhook.rs');
  const prodRs = botWebhookRs.slice(0, testModIdx);
  assert.doesNotMatch(prodRs, /\.unwrap\(|\.expect\(|panic!\(|println!\(|eprintln!\(|dbg!\(/);
  assert.match(prodRs, /field\("sender_key_once",\s*&"\[REDACTED\]"\)/);
  assert.match(prodRs, /self\.sender_key_once\.zeroize\(\)/);
  assert.match(prodRs, /"transfer-encoding"/);
  assert.match(prodRs, /"duplicate_content_length"/);
  assert.match(prodRs, /MAX_RATE_LIMIT_BUCKETS/);
  assert.match(prodRs, /Self::prune_map/);
  assert.match(prodRs, /constant_time_eq_bytes/);
  assert.match(prodRs, /dummy_verify_sender_key/);
  assert.match(prodRs, /FILE_ATTRIBUTE_REPARSE_POINT/);
  assert.match(prodRs, /UNTRUSTED_WEBHOOK_BODY:/);
});
