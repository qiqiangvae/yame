import { invoke } from '@tauri-apps/api/core';
import type {
  AgentCliStatus,
  AgentSkillStatus,
  AgentStatus,
  AppConfig,
  AppIcon,
  Bootstrap,
  CreateNodeInput,
  Environment,
  BranchInfo,
  BranchSwitchOutcome,
  ChangeEntity,
  CommitOutcome,
  CookieInput,
  CookieKey,
  CookiePreview,
  CookieRecord,
  EntityDiff,
  PushOutcome,
  RemoteStatus,
  RestoreOutcome,
  RestorePreview,
  SensitiveFinding,
  SnapshotInfo,
  UpdateInfo,
  UpdateOutcome,
  UpdatePreview,
  UpdateResolution,
  HistoryEntry,
  HistoryInput,
  HistorySnapshot,
  Hook,
  ImportSummary,
  FlowPatch,
  KnownIssue,
  MoveNodeInput,
  OAuthRequestInput,
  OAuthToken,
  SaveEnvironmentInput,
  SendRequestInput,
  SendResult,
  SetEnvironmentVariablesInput,
  TestRunRecord,
  TreeNode,
  WorkspaceData,
  WorkspaceMeta,
} from './types';
import type { ScriptInput, ScriptOutput } from './lib/hookProtocol';

export const api = {
  bootstrap: () => invoke<Bootstrap>('bootstrap'),
  patchConfig: (patch: unknown) => invoke<AppConfig>('patch_config', { patch }),
  setAppIcon: (icon: AppIcon) => invoke<void>('set_app_icon', { icon }),

  importBackground: (path: string) =>
    invoke<string>('import_background', { path }),
  readBackground: (rel: string) =>
    invoke<ArrayBuffer>('read_background', { rel }),
  removeBackground: (rel: string) => invoke<void>('remove_background', { rel }),

  loadWorkspace: (workspaceId: string) =>
    invoke<WorkspaceData>('load_workspace', { workspaceId }),
  createWorkspace: (name: string) => invoke<WorkspaceMeta>('create_workspace', { name }),
  renameWorkspace: (workspaceId: string, name: string) =>
    invoke<WorkspaceMeta>('rename_workspace', { workspaceId, name }),
  // `undefined` leaves a field alone; an empty `mark` clears it.
  updateWorkspaceStyle: (
    workspaceId: string,
    mark?: string,
    color?: string,
  ) => invoke<WorkspaceMeta>('update_workspace_style', { workspaceId, mark, color }),
  deleteWorkspace: (workspaceId: string) =>
    invoke<void>('delete_workspace', { workspaceId }),
  moveWorkspace: (workspaceId: string, index: number) =>
    invoke<void>('move_workspace', { workspaceId, index }),
  setActiveWorkspace: (workspaceId: string) =>
    invoke<WorkspaceMeta>('set_active_workspace', { workspaceId }),
  saveWorkspaceHooks: (workspaceId: string, hooks: Hook[]) =>
    invoke<Hook[]>('save_workspace_hooks', { input: { workspaceId, hooks } }),

  createNode: (input: CreateNodeInput) => invoke<TreeNode>('create_node', { input }),
  // `force` is the answer to the conflict prompt: write over what another
  // process (the CLI) put on disk instead of refusing.
  updateRequest: (
    workspaceId: string,
    requestId: string,
    patch: unknown,
    relPath?: string,
    force = false,
  ) =>
    invoke<TreeNode>('update_request', {
      workspaceId,
      requestId,
      relPath,
      patch,
      force,
    }),
  updateFlow: (workspaceId: string, flowId: string, patch: FlowPatch) =>
    invoke<TreeNode>('update_flow', { workspaceId, flowId, patch }),
  renameNode: (workspaceId: string, nodeId: string, name: string) =>
    invoke<TreeNode>('rename_node', { workspaceId, nodeId, name }),
  deleteNode: (workspaceId: string, nodeId: string) =>
    invoke<void>('delete_node', { workspaceId, nodeId }),
  moveNode: (input: MoveNodeInput) => invoke<void>('move_node', { input }),
  duplicateRequest: (workspaceId: string, requestId: string, name: string) =>
    invoke<TreeNode>('duplicate_request', { workspaceId, requestId, name }),
  duplicateFlow: (workspaceId: string, flowId: string, name: string) =>
    invoke<TreeNode>('duplicate_flow', { workspaceId, flowId, name }),

  // `force` is the same answer to the conflict prompt as `updateRequest`.
  saveEnvironment: (input: SaveEnvironmentInput, force = false) =>
    invoke<Environment>('save_environment', { input, force }),
  deleteEnvironment: (workspaceId: string, envId: string) =>
    invoke<string | null>('delete_environment', { workspaceId, envId }),
  setActiveEnvironment: (workspaceId: string, envId: string | null) =>
    invoke<void>('set_active_environment', { workspaceId, envId }),
  setEnvironmentVariables: (input: SetEnvironmentVariablesInput) =>
    invoke<Environment>('set_environment_variables', { input }),

  addHistory: (workspaceId: string, entry: HistoryInput) =>
    invoke<HistoryEntry>('add_history', { workspaceId, entry }),
  readHistorySnapshot: (workspaceId: string, id: string) =>
    invoke<HistorySnapshot | null>('read_history_snapshot', { workspaceId, id }),
  clearHistory: (workspaceId: string) => invoke<void>('clear_history', { workspaceId }),
  importProject: (workspaceId: string, path: string) =>
    invoke<ImportSummary>('import_project', { workspaceId, path }),

  // Test-mode run records live under `<root>/test-runs/<workspaceId>/`, outside
  // the workspace repository. They are their own files, not workspace entities:
  // no command below touches the workspace tree.
  saveTestRun: (workspaceId: string, record: TestRunRecord) =>
    invoke<TestRunRecord[]>('save_test_run_cmd', { workspaceId, record }),
  listTestRuns: (workspaceId: string) =>
    invoke<TestRunRecord[]>('list_test_runs_cmd', { workspaceId }),
  clearTestRuns: (workspaceId: string) =>
    invoke<void>('clear_test_runs_cmd', { workspaceId }),

  // The failures the user already knows about, in `known.json` beside the
  // records. Marking is per scope + flow + case + root-cause signature.
  listKnownIssues: (workspaceId: string) =>
    invoke<KnownIssue[]>('list_known_issues_cmd', { workspaceId }),
  saveKnownIssue: (workspaceId: string, issue: KnownIssue) =>
    invoke<KnownIssue[]>('save_known_issue_cmd', { workspaceId, issue }),
  removeKnownIssue: (
    workspaceId: string,
    issue: Pick<KnownIssue, 'scopeId' | 'flowId' | 'caseId' | 'signature'>,
  ) =>
    invoke<KnownIssue[]>('remove_known_issue_cmd', {
      workspaceId,
      scopeId: issue.scopeId,
      flowId: issue.flowId,
      caseId: issue.caseId,
      signature: issue.signature,
    }),

  listCookies: (workspaceId: string) =>
    invoke<CookieRecord[]>('list_cookies', { workspaceId }),
  saveCookie: (workspaceId: string, input: CookieInput) =>
    invoke<CookieRecord>('save_cookie', { workspaceId, input }),
  deleteCookies: (workspaceId: string, keys: CookieKey[]) =>
    invoke<void>('delete_cookies', { workspaceId, keys }),
  clearCookies: (workspaceId: string, domain: string | null = null) =>
    invoke<number>('clear_cookies', { workspaceId, domain }),
  previewCookieHeader: (workspaceId: string, url: string, manualCookieHeader: boolean) =>
    invoke<CookiePreview>('preview_cookie_header', {
      workspaceId,
      url,
      manualCookieHeader,
    }),

  sendRequest: (
    workspaceId: string | null,
    requestName: string | null,
    environmentName: string | null,
    input: SendRequestInput,
  ) =>
    invoke<SendResult>('send_request', {
      workspaceId,
      requestName,
      environmentName,
      input,
    }),
  cancelRequest: (requestId: string) =>
    invoke<void>('cancel_request', { requestId }),
  oauthAuthorize: (input: OAuthRequestInput) =>
    invoke<OAuthToken>('oauth_authorize', { input }),
  oauthExchange: (input: OAuthRequestInput) =>
    invoke<OAuthToken>('oauth_exchange', { input }),
  oauthRefresh: (input: OAuthRequestInput) =>
    invoke<OAuthToken>('oauth_refresh', { input }),
  oauthEnsureToken: (input: OAuthRequestInput) =>
    invoke<OAuthToken>('oauth_ensure_token', { input }),
  oauthTokenStatus: (input: OAuthRequestInput) =>
    invoke<OAuthToken | null>('oauth_token_status', { input }),
  oauthCancel: (flowId: string) => invoke<void>('oauth_cancel', { flowId }),

  /** Runs one `script` hook; the Rust side owns the sandbox and its limits. */
  runScriptHook: (input: ScriptInput) =>
    invoke<ScriptOutput>('run_script_hook', { input }),
  saveExportFile: (
    defaultName: string,
    filterName: string,
    extensions: string[],
    contents: string,
    isBase64: boolean,
  ) =>
    invoke<boolean>('save_export_file', {
      defaultName,
      filterName,
      extensions,
      contents,
      isBase64,
    }),
  writeDevExport: (contents: string) =>
    invoke<boolean>('write_dev_export', { contents }),

  versionChanges: (workspaceId: string) =>
    invoke<ChangeEntity[]>('version_changes', { workspaceId }),
  versionSensitive: (workspaceId: string) =>
    invoke<SensitiveFinding[]>('version_sensitive', { workspaceId }),
  versionCommit: (workspaceId: string, message: string, force: boolean) =>
    invoke<CommitOutcome>('version_commit', { workspaceId, message, force }),
  versionSnapshots: (workspaceId: string, limit = 30, path?: string | null) =>
    invoke<SnapshotInfo[]>('version_snapshots', { workspaceId, limit, path }),
  versionSnapshotDetail: (workspaceId: string, hash: string) =>
    invoke<ChangeEntity[]>('version_snapshot_detail', { workspaceId, hash }),
  versionEntityDiff: (workspaceId: string, entityId: string, hash?: string | null) =>
    invoke<EntityDiff>('version_entity_diff', { workspaceId, entityId, hash }),
  versionRestorePreview: (workspaceId: string, hash: string) =>
    invoke<RestorePreview>('version_restore_preview', { workspaceId, hash }),
  versionRestore: (workspaceId: string, hash: string, force = false) =>
    invoke<RestoreOutcome>('version_restore', { workspaceId, hash, force }),
  versionRestoreFile: (
    workspaceId: string,
    hash: string,
    sourcePath: string,
    targetPath: string,
    force = false,
  ) =>
    invoke<RestoreOutcome>('version_restore_file', {
      workspaceId,
      hash,
      sourcePath,
      targetPath,
      force,
    }),
  versionRemoteStatus: (workspaceId: string) =>
    invoke<RemoteStatus>('version_remote_status', { workspaceId }),
  versionSetRemote: (workspaceId: string, url: string) =>
    invoke<RemoteStatus>('version_set_remote', { workspaceId, url }),
  versionUpdatePreview: (workspaceId: string) =>
    invoke<UpdatePreview>('version_update_preview', { workspaceId }),
  versionApplyUpdate: (workspaceId: string, resolutions: UpdateResolution[]) =>
    invoke<UpdateOutcome>('version_apply_update', { workspaceId, resolutions }),
  versionPush: (workspaceId: string) =>
    invoke<PushOutcome>('version_push', { workspaceId }),
  versionBranches: (workspaceId: string) =>
    invoke<BranchInfo[]>('version_branches', { workspaceId }),
  versionSwitchBranch: (workspaceId: string, branch: string, force = false) =>
    invoke<BranchSwitchOutcome>('version_switch_branch', { workspaceId, branch, force }),

  updateCheck: () => invoke<UpdateInfo>('update_check'),
  // `notes` travels with the download so the installer's fallback and the
  // changelog cache both see the release body without a second GitHub call.
  updateDownload: (
    version: string,
    assetName: string,
    assetUrl: string,
    notes: string | null = null,
  ) => invoke<string>('update_download', { version, assetName, assetUrl, notes }),
  updateCancel: () => invoke<void>('update_cancel'),
  updateNotes: (version: string) => invoke<string>('update_notes', { version }),
  updateMenuState: (
    phase: string,
    version: string | null = null,
    percent: number | null = null,
  ) => invoke<void>('update_menu_state', { phase, version, percent }),
  updateInstall: (path: string) =>
    invoke<{ installed: boolean }>('update_install', { path }),
  updateRestart: () => invoke<void>('update_restart'),

  agentStatus: (skillsDir: string) =>
    invoke<AgentStatus>('agent_status', { skillsDir }),
  installCli: () => invoke<AgentCliStatus>('install_cli'),
  uninstallCli: () => invoke<AgentCliStatus>('uninstall_cli'),
  installSkill: (skillsDir: string) =>
    invoke<AgentSkillStatus>('install_skill', { skillsDir }),
  uninstallSkill: (skillsDir: string) =>
    invoke<AgentSkillStatus>('uninstall_skill', { skillsDir }),
};