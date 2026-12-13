/** 管家区域的固定信息架构；执行引擎只决定各工作面的内容。 */
export type ButlerWorkspaceView =
  | 'guide'
  | 'ketchup'
  | 'conversation'
  | 'harness'
  | 'hosting'
  | 'routines'
  | 'plugins'
  | 'kanban'
  | 'assistant'
  | 'acp-hub'
  | 'token-usage';

export const PRIMARY_BUTLER_VIEWS = ['ketchup', 'conversation', 'harness'] as const;
export const DEFAULT_BUTLER_VIEW: ButlerWorkspaceView = 'ketchup';
