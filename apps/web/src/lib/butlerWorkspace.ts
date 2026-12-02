/** 管家区域的固定信息架构；执行引擎只决定各工作面的内容。 */
export type ButlerWorkspaceView =
  | 'conversation'
  | 'hosting'
  | 'routines'
  | 'plugins'
  | 'kanban'
  | 'assistant'
  | 'acp-hub'
  | 'token-usage';
