# MyGo 与 Electron 桌面协议逐项对照

由 `node scripts/audit-mygo-parity.mjs` 生成。功能结论、验收范围和优先级见 [日常替代审计](MYGO_PARITY.md)。

共 280 项，同名引用 223，未检出 15，专用协议 19，原生路径 23。

以 `src/desktop/protocol.ts` 中的 desktopIpc 为全集，含事件和窗口操作。按声明顺序逐项列出。证据路径相对于 `native/mygo-desktop/internal`，顶层 Go 文件除外。

- 同名引用表示 Go 生产源码出现了同名字面量。仅列排序后的首个文件，可能是事件、字段或配置名，不能证明调用成功。
- 专用协议列出替代部分或全部用途的桥接操作。原生路径标明本机实现，终端和项目浏览器不与原版共享标签或视图。
- 未检出表示没有找到上述入口。动态调用、服务内部复用及间接事件可能漏计。界面独有功能另见功能审计。
- 本表不计算完成率。运行 `node scripts/audit-mygo-parity.mjs --check` 检查协议或引用变化以及常见的 preload 别名误用。

| 协议键 | Electron 通道 | 静态分类 | MyGo 线索 |
| --- | --- | --- | --- |
| `activitySuggestions` | `desktop:activity:suggestions` | 同名引用 | app/hero.go |
| `bootstrap` | `desktop:bootstrap` | 同名引用 | app/store.go |
| `openProject` | `desktop:project:open` | 同名引用 | app/nav.go |
| `createEmptyProject` | `desktop:project:create-empty` | 同名引用 | app/dialogs.go |
| `selectProject` | `desktop:project:select` | 同名引用 | app/nav.go |
| `commitSelection` | `desktop:selection:commit` | 同名引用 | app/nav.go |
| `setActiveView` | `desktop:ui:active-view` | 未检出 | — |
| `setProjectPinned` | `desktop:project:pin` | 同名引用 | app/sessions.go |
| `reorderProjects` | `desktop:project:reorder` | 同名引用 | app/sessions.go |
| `renameProject` | `desktop:project:rename` | 同名引用 | app/dialogs.go |
| `removeProject` | `desktop:project:remove` | 同名引用 | app/sessions.go |
| `refreshProject` | `desktop:project:refresh` | 同名引用 | app/sessions.go |
| `listProjectBranches` | `desktop:project:branches` | 同名引用 | panels/git.go |
| `projectGitStatus` | `desktop:project:git:status` | 同名引用 | panels/git.go |
| `initializeProjectGit` | `desktop:project:git:init` | 同名引用 | panels/git.go |
| `commitProjectFiles` | `desktop:project:git:commit` | 同名引用 | panels/git.go |
| `projectGitRemote` | `desktop:project:git:remote` | 同名引用 | panels/git.go |
| `switchProjectBranch` | `desktop:project:branch:switch` | 同名引用 | app/inspector.go |
| `createProjectBranch` | `desktop:project:branch:create` | 同名引用 | app/inspector.go |
| `revealProject` | `desktop:project:reveal` | 同名引用 | app/sidebar_view.go |
| `openProjectTerminal` | `desktop:project:terminal` | 同名引用 | app/sidebar_view.go |
| `startDraft` | `desktop:session:draft` | 同名引用 | app/composer.go |
| `readEarlierHistory` | `desktop:session:earlier` | 专用协议 | session.earlier · app/links.go |
| `readSessionTrace` | `desktop:session:trace` | 专用协议 | turn.trace · app/trace_view.go |
| `toolOptimizationStats` | `desktop:tools:optimization-stats` | 同名引用 | settings/page_tokens.go |
| `toolOptimizationDetail` | `desktop:tools:optimization-detail` | 同名引用 | settings/page_tokens.go |
| `rtkStatus` | `desktop:tools:rtk-status` | 未检出 | — |
| `openSession` | `desktop:session:open` | 专用协议 | session.open · app/nav.go |
| `retryRuntime` | `desktop:runtime:retry` | 同名引用 | app/store.go |
| `sessionHandoff` | `desktop:session:handoff` | 专用协议 | session.handoff · app/launch.go |
| `referenceOpen` | `desktop:references:open` | 原生路径 | app/launch.go |
| `listSessionTreePage` | `desktop:session:tree-page` | 同名引用 | app/catalog.go |
| `searchSessions` | `desktop:session:search` | 同名引用 | app/search.go |
| `renameSession` | `desktop:session:rename` | 同名引用 | app/dialogs.go |
| `pinSession` | `desktop:session:pin` | 同名引用 | app/sessions.go |
| `archiveSession` | `desktop:session:archive` | 同名引用 | app/sessions.go |
| `setSessionFastMode` | `desktop:session:fast-mode` | 同名引用 | app/chatprefs.go |
| `setSessionToolSelection` | `desktop:session:tool-selection` | 同名引用 | app/chatprefs.go |
| `markSessionRead` | `desktop:session:mark-read` | 未检出 | — |
| `duplicateSession` | `desktop:session:duplicate` | 同名引用 | app/sessions.go |
| `confirmSessionDeletion` | `desktop:sessions:confirm-delete` | 同名引用 | app/sidebar.go |
| `deleteSessions` | `desktop:sessions:delete-confirmed` | 同名引用 | app/sidebar.go |
| `exportSession` | `desktop:session:export` | 同名引用 | app/sidebar_view.go |
| `importSession` | `desktop:session:import` | 同名引用 | app/sessions.go |
| `applicationImports` | `desktop:imports:snapshot` | 同名引用 | settings/page_imports.go |
| `applicationImportsChanged` | `desktop:imports:changed` | 同名引用 | app/store.go |
| `previewApplicationImport` | `desktop:imports:preview` | 同名引用 | settings/page_imports.go |
| `runApplicationImport` | `desktop:imports:run` | 同名引用 | settings/page_imports.go |
| `setApplicationImportSync` | `desktop:imports:sync:set` | 同名引用 | settings/page_imports.go |
| `configureApplicationImportSync` | `desktop:imports:sync:selection` | 同名引用 | settings/page_imports.go |
| `syncApplicationImports` | `desktop:imports:sync:run` | 同名引用 | settings/page_imports.go |
| `preparePrompt` | `desktop:agent:prepare-prompt` | 同名引用 | app/composer.go |
| `sendPrompt` | `desktop:agent:send` | 专用协议 | send · app/composer.go |
| `mutateQueuedMessage` | `desktop:agent:queue:mutate` | 同名引用 | app/composer.go |
| `toolCatalog` | `desktop:agent:tool-catalog` | 专用协议 | composer.catalog · app/chatprefs.go |
| `resumeInterruptedTurn` | `desktop:agent:resume-interrupted` | 专用协议 | run.resume · app/composer.go |
| `editPrompt` | `desktop:agent:edit` | 专用协议 | run.edit · app/composer.go |
| `retryPrompt` | `desktop:agent:retry` | 专用协议 | run.retry · app/store.go |
| `switchMessageVersion` | `desktop:agent:message-version` | 专用协议 | message.version · app/timeline.go |
| `cancelRun` | `desktop:agent:cancel` | 专用协议 | run.stop · app/remote_client.go |
| `runSlashCommand` | `desktop:agent:slash` | 同名引用 | app/commands.go |
| `resolvePermission` | `desktop:permission:resolve` | 专用协议 | permission.resolve · app/cards.go |
| `answerUserInput` | `desktop:input:answer` | 专用协议 | question.answer · app/cards.go |
| `setPermissionMode` | `desktop:permission:mode` | 同名引用 | app/store.go |
| `switchModel` | `desktop:model:switch` | 同名引用 | app/chatprefs.go |
| `testModelConfiguration` | `desktop:model:test-configuration` | 同名引用 | settings/models_login.go |
| `testToolModel` | `desktop:model:test-tool-model` | 同名引用 | settings/page_general.go |
| `readModelApiKey` | `desktop:model:read-api-key` | 同名引用 | settings/page_models.go |
| `fetchModelCatalog` | `desktop:model:fetch-catalog` | 同名引用 | settings/memory_embedding.go |
| `startModelLogin` | `desktop:model:login:start` | 同名引用 | settings/providers.go |
| `cancelModelLogin` | `desktop:model:login:cancel` | 同名引用 | settings/providers.go |
| `compact` | `desktop:agent:compact` | 同名引用 | kit/appearance.go |
| `runtimeProjection` | `desktop:runtime:projection` | 同名引用 | app/runtime_view.go |
| `taskInspection` | `desktop:task:inspection` | 专用协议 | task.read · app/task.go |
| `readBackgroundProcessOutput` | `desktop:process:output` | 同名引用 | app/background.go |
| `stopBackgroundProcess` | `desktop:process:stop` | 同名引用 | app/background.go |
| `planProjection` | `desktop:runtime:plans` | 同名引用 | app/plan.go |
| `runtimeMutation` | `desktop:runtime:mutation` | 同名引用 | app/plan.go |
| `automationOverview` | `desktop:automation:overview` | 同名引用 | settings/page_automations.go |
| `runtimeEvents` | `desktop:runtime:events` | 未检出 | — |
| `openBrowser` | `desktop:browser:open` | 原生路径 | panels/browser.go |
| `browserSnapshot` | `desktop:browser:snapshot` | 原生路径 | panels/browser.go |
| `browserInspect` | `desktop:browser:inspect` | 同名引用 | panels/browser.go |
| `browserCapture` | `desktop:browser:capture` | 同名引用 | panels/browser.go |
| `browserRelayStatus` | `desktop:browser:relay-status` | 同名引用 | settings/page_browser.go |
| `remoteAccessStatus` | `desktop:remote:status` | 同名引用 | settings/page_remote.go |
| `personalMain` | `desktop:personal:main` | 同名引用 | app/sessions.go |
| `personalSettings` | `desktop:personal:settings` | 同名引用 | settings/page_personal.go |
| `personalUpdateSettings` | `desktop:personal:update-settings` | 同名引用 | settings/page_personal.go |
| `personalSetCheckIn` | `desktop:personal:set-check-in` | 同名引用 | settings/page_automations.go |
| `personalSetMain` | `desktop:personal:set-main` | 同名引用 | app/sessions.go |
| `personalNewMain` | `desktop:personal:new-main` | 同名引用 | settings/page_personal.go |
| `personalPastMains` | `desktop:personal:past-mains` | 同名引用 | settings/page_personal.go |
| `personalOverview` | `desktop:personal:overview` | 同名引用 | app/personal.go |
| `personalAction` | `desktop:personal:action` | 同名引用 | app/personal.go |
| `personalPreferences` | `desktop:personal:preferences` | 同名引用 | settings/page_personal.go |
| `personalAddPreference` | `desktop:personal:add-preference` | 同名引用 | settings/page_personal.go |
| `personalRemovePreference` | `desktop:personal:remove-preference` | 同名引用 | settings/page_personal.go |
| `messageReact` | `desktop:message:react` | 专用协议 | message.react · app/message_actions.go |
| `remoteAccessStart` | `desktop:remote:start` | 同名引用 | settings/page_remote.go |
| `remoteAccessStop` | `desktop:remote:stop` | 同名引用 | settings/page_remote.go |
| `remoteAccessRegenerate` | `desktop:remote:regenerate` | 同名引用 | settings/page_remote.go |
| `remoteAccessChanged` | `desktop:remote:changed` | 同名引用 | settings/center.go |
| `remoteAccessSetHostName` | `desktop:remote:host-name` | 同名引用 | settings/page_remote.go |
| `remoteAccessSetRelay` | `desktop:remote:relay` | 同名引用 | settings/page_remote.go |
| `remoteAccessSetToken` | `desktop:remote:token` | 同名引用 | settings/page_remote.go |
| `remoteAccessRemoveDevice` | `desktop:remote:remove-device` | 同名引用 | settings/page_remote.go |
| `remoteAccessSetRemoteControl` | `desktop:remote:set-remote-control` | 同名引用 | settings/page_remote.go |
| `remoteClientStatus` | `desktop:remote-client:status` | 同名引用 | settings/remote_client.go |
| `remoteClientOpen` | `desktop:remote-client:open` | 同名引用 | settings/remote_client.go |
| `remoteClientForget` | `desktop:remote-client:forget` | 同名引用 | settings/remote_client.go |
| `remoteClientSetOpenOnLaunch` | `desktop:remote-client:open-on-launch` | 同名引用 | settings/remote_client.go |
| `remoteHosts` | `desktop:remote-hosts:list` | 同名引用 | app/dialogs.go |
| `remoteHostCreate` | `desktop:remote-hosts:create` | 同名引用 | settings/page_remote.go |
| `remoteHostRemove` | `desktop:remote-hosts:remove` | 同名引用 | settings/page_remote.go |
| `remoteHostTest` | `desktop:remote-hosts:test` | 同名引用 | settings/page_remote.go |
| `remoteHostBrowse` | `desktop:remote-hosts:browse` | 同名引用 | app/dialogs.go |
| `remoteHostOpenProject` | `desktop:remote-hosts:open-project` | 同名引用 | app/dialogs.go |
| `browserRelayInstall` | `desktop:browser:relay-install` | 同名引用 | settings/page_browser.go |
| `browserRelayOpenChrome` | `desktop:browser:relay-open-chrome` | 同名引用 | settings/page_browser.go |
| `browserRelaySetup` | `desktop:browser:relay-setup` | 同名引用 | settings/page_browser.go |
| `browserRelayDisconnect` | `desktop:browser:relay-disconnect` | 同名引用 | settings/page_browser.go |
| `browserEnvironments` | `desktop:browser:environments` | 同名引用 | panels/browser.go |
| `browserEnvironmentCreate` | `desktop:browser:environment:create` | 同名引用 | settings/page_browser.go |
| `browserEnvironmentUpdate` | `desktop:browser:environment:update` | 同名引用 | settings/page_browser.go |
| `browserEnvironmentDelete` | `desktop:browser:environment:delete` | 同名引用 | settings/page_browser.go |
| `browserEnvironmentClear` | `desktop:browser:environment:clear` | 同名引用 | settings/page_browser.go |
| `browserEnvironmentImportCookies` | `desktop:browser:environment:import-cookies` | 同名引用 | settings/page_browser.go |
| `browserAction` | `desktop:browser:action` | 原生路径 | panels/browser.go |
| `browserBounds` | `desktop:browser:bounds` | 原生路径 | panels/browser.go |
| `browserState` | `desktop:browser:state` | 原生路径 | panels/browser.go |
| `browserOpenRequest` | `desktop:browser:request` | 未检出 | — |
| `startProjectPreview` | `desktop:project:preview:start` | 同名引用 | panels/preview.go |
| `projectPreviewAvailability` | `desktop:project:preview:availability` | 同名引用 | panels/preview.go |
| `projectPreviewStatus` | `desktop:project:preview:status` | 同名引用 | panels/preview.go |
| `stopProjectPreview` | `desktop:project:preview:stop` | 同名引用 | panels/preview.go |
| `cookieJarStatus` | `desktop:browser:cookies:status` | 未检出 | — |
| `exportCookies` | `desktop:browser:cookies:export` | 同名引用 | settings/page_search.go |
| `importCookies` | `desktop:browser:cookies:import` | 同名引用 | settings/page_search.go |
| `listBrowserProfiles` | `desktop:browser:profiles:list` | 同名引用 | panels/browser_profiles.go |
| `importBrowserProfile` | `desktop:browser:profiles:import` | 同名引用 | panels/browser_profiles.go |
| `clearCookies` | `desktop:browser:cookies:clear` | 同名引用 | settings/page_search.go |
| `personalizationOverview` | `desktop:personalization:overview` | 未检出 | — |
| `saveChatPersonalization` | `desktop:personalization:save-chat` | 同名引用 | app/chatprefs.go |
| `memoryOverview` | `desktop:memory:overview` | 未检出 | — |
| `memoryStats` | `desktop:memory:stats` | 同名引用 | settings/memory_embedding.go |
| `memoryEntries` | `desktop:memory:entries` | 同名引用 | settings/page_memory.go |
| `referenceKinds` | `desktop:references:kinds` | 同名引用 | panels/references.go |
| `referenceSearch` | `desktop:references:search` | 同名引用 | app/completion.go |
| `referenceResolve` | `desktop:references:resolve` | 同名引用 | app/links.go |
| `referenceBacklinks` | `desktop:references:backlinks` | 同名引用 | app/message_references.go |
| `referenceCaptureSnippet` | `desktop:references:snippet` | 同名引用 | panels/references.go |
| `referenceCaptureQuote` | `desktop:references:quote` | 未检出 | — |
| `referenceCaptureSelectionQuote` | `desktop:references:selection-quote` | 同名引用 | app/message_references.go |
| `referenceForMessage` | `desktop:references:message` | 同名引用 | app/message_references.go |
| `referenceDateDetail` | `desktop:references:date-detail` | 同名引用 | app/reference_date.go |
| `referenceDateCalendar` | `desktop:references:date-calendar` | 同名引用 | app/reference_date.go |
| `referenceIndexOriginal` | `desktop:references:index-original` | 同名引用 | app/reference_date.go |
| `referenceCancelIndex` | `desktop:references:cancel-index` | 同名引用 | app/reference_date.go |
| `saveMemorySettings` | `desktop:memory:save-settings` | 未检出 | — |
| `identityOverview` | `desktop:identity:overview` | 未检出 | — |
| `saveIdentityDocument` | `desktop:identity:save-document` | 未检出 | — |
| `settingsSnapshot` | `desktop:settings:snapshot` | 同名引用 | settings/draft.go |
| `saveSettings` | `desktop:settings:save` | 同名引用 | settings/draft.go |
| `stageSettingsCredential` | `desktop:settings:credential:stage` | 同名引用 | settings/draft.go |
| `completeModelLoginForSettings` | `desktop:settings:model-login:complete` | 同名引用 | settings/providers.go |
| `releaseSettingsCredentials` | `desktop:settings:credential:release` | 同名引用 | settings/draft.go |
| `settingsDraftState` | `desktop:settings:draft-state` | 同名引用 | settings/draft.go |
| `settingsCloseRequest` | `desktop:settings:close-request` | 原生路径 | settings/center.go |
| `settingsCloseResponse` | `desktop:settings:close-response` | 原生路径 | settings/center.go |
| `activitySnapshot` | `desktop:activity:snapshot` | 同名引用 | app/tray.go |
| `maskingOverview` | `desktop:masking:overview` | 同名引用 | settings/page_privacy.go |
| `maskingDetail` | `desktop:masking:detail` | 同名引用 | settings/page_privacy.go |
| `maskingClear` | `desktop:masking:clear` | 同名引用 | settings/page_privacy.go |
| `activityPermissions` | `desktop:activity:permissions` | 同名引用 | settings/page_activity.go |
| `activitySettings` | `desktop:activity:settings` | 同名引用 | app/tray.go |
| `activityApplications` | `desktop:activity:applications` | 同名引用 | settings/page_activity.go |
| `activityUpdateSettings` | `desktop:activity:update-settings` | 同名引用 | app/tray.go |
| `activityRequestPermission` | `desktop:activity:request-permission` | 同名引用 | settings/page_activity.go |
| `activitySearch` | `desktop:activity:search` | 同名引用 | settings/page_activity.go |
| `activitySessionDetail` | `desktop:activity:session-detail` | 同名引用 | settings/activity_detail.go |
| `activitySnapshotPreview` | `desktop:activity:snapshot-preview` | 同名引用 | settings/activity_detail.go |
| `activityReport` | `desktop:activity:report` | 同名引用 | app/tray.go |
| `threadBriefRequest` | `desktop:thread-brief:request` | 同名引用 | app/project_suggestions.go |
| `threadBriefChanged` | `desktop:thread-brief:changed` | 同名引用 | app/project_suggestions.go |
| `dailyMemoryNote` | `desktop:memory:daily-note` | 同名引用 | settings/activity_detail.go |
| `activityClear` | `desktop:activity:clear` | 同名引用 | settings/page_activity.go |
| `activityReanalyze` | `desktop:activity:reanalyze` | 同名引用 | settings/page_activity.go |
| `activityRetryFailed` | `desktop:activity:retry-failed` | 同名引用 | settings/page_activity.go |
| `activityEvent` | `desktop:activity:event` | 同名引用 | app/tray.go |
| `searchMemory` | `desktop:memory:search` | 同名引用 | settings/page_memory.go |
| `addMemoryEntry` | `desktop:memory:add` | 同名引用 | settings/page_memory.go |
| `updateMemoryEntry` | `desktop:memory:update` | 同名引用 | settings/page_memory.go |
| `deleteMemoryEntry` | `desktop:memory:delete-entry` | 同名引用 | settings/page_memory.go |
| `archiveMemoryEntry` | `desktop:memory:archive-entry` | 同名引用 | settings/memory_sleep.go |
| `archivedMemoryEntries` | `desktop:memory:archived-entries` | 同名引用 | settings/page_memory.go |
| `runMemorySleep` | `desktop:memory:sleep-run` | 同名引用 | settings/memory_sleep.go |
| `memorySleepStatus` | `desktop:memory:sleep-status` | 同名引用 | settings/page_memory.go |
| `memorySleepRuns` | `desktop:memory:sleep-runs` | 同名引用 | settings/page_memory.go |
| `previewMemorySleep` | `desktop:memory:sleep-preview` | 同名引用 | settings/memory_sleep.go |
| `cancelMemorySleep` | `desktop:memory:sleep-cancel` | 同名引用 | settings/memory_sleep.go |
| `clearMemory` | `desktop:memory:clear` | 同名引用 | settings/page_memory.go |
| `memoryEmbeddingStatus` | `desktop:memory:embedding-status` | 同名引用 | settings/memory_embedding.go |
| `downloadMemoryEmbeddingModel` | `desktop:memory:embedding-download` | 同名引用 | settings/memory_embedding.go |
| `cancelMemoryEmbeddingDownload` | `desktop:memory:embedding-cancel-download` | 同名引用 | settings/memory_embedding.go |
| `deleteMemoryEmbeddingModel` | `desktop:memory:embedding-delete` | 同名引用 | settings/memory_embedding.go |
| `rebuildMemoryEmbeddingIndex` | `desktop:memory:embedding-rebuild` | 同名引用 | settings/memory_embedding.go |
| `cancelMemoryEmbeddingRebuild` | `desktop:memory:embedding-cancel-rebuild` | 同名引用 | settings/memory_embedding.go |
| `saveAttachment` | `desktop:attachment:save` | 专用协议 | attachment.add · app/composer.go |
| `resolveDroppedFile` | `desktop:attachment:resolve-path` | 专用协议 | attachment.add · app/composer.go |
| `listWorkspaceDirectory` | `desktop:file:list-directory` | 同名引用 | panels/files.go |
| `workspaceFileIndex` | `desktop:file:index` | 同名引用 | app/search.go |
| `readWorkspaceFile` | `desktop:file:read` | 同名引用 | panels/files.go |
| `htmlPreviewUrl` | `desktop:file:html-preview-url` | 同名引用 | panels/files.go |
| `getWorkspaceMediaUrl` | `desktop:file:media-url` | 同名引用 | app/markdown_media_view.go |
| `readInlineImage` | `desktop:file:read-image` | 同名引用 | app/markdown_media_view.go |
| `openWorkspaceFile` | `desktop:file:open` | 同名引用 | app/attachments.go |
| `openExternal` | `desktop:external:open` | 同名引用 | settings/page_mcp.go |
| `openSystemSettings` | `desktop:system-settings:open` | 同名引用 | app/quick_chat.go |
| `setSidebarWidth` | `desktop:ui:sidebar-width` | 同名引用 | app/sidebar_view.go |
| `setFilePanelWidth` | `desktop:ui:file-panel-width` | 同名引用 | panels/inspector.go |
| `setThemePreference` | `desktop:ui:theme` | 同名引用 | settings/draft.go |
| `setFontPreference` | `desktop:ui:font` | 同名引用 | app/store.go |
| `previewAppearance` | `desktop:ui:appearance-preview` | 同名引用 | settings/draft.go |
| `appearanceChanged` | `desktop:ui:appearance-changed` | 同名引用 | app/store.go |
| `quickChatToggle` | `desktop:quickchat:toggle` | 原生路径 | app/quick_chat.go |
| `quickChatHide` | `desktop:quickchat:hide` | 原生路径 | app/quick_chat.go |
| `quickChatClose` | `desktop:quickchat:close` | 原生路径 | app/quick_chat.go |
| `quickChatOpenInMain` | `desktop:quickchat:open-in-main` | 原生路径 | app/quick_chat.go |
| `quickChatScreenContext` | `desktop:quickchat:screen-context` | 原生路径 | app/quick_chat.go |
| `quickChatRecaptureContext` | `desktop:quickchat:recapture-context` | 同名引用 | app/quick_chat.go |
| `quickChatTraverseApp` | `desktop:quickchat:traverse-app` | 同名引用 | app/quick_chat.go |
| `quickChatGetClickThrough` | `desktop:quickchat:get-clickthrough` | 原生路径 | app/quick_chat.go |
| `quickChatSetClickThrough` | `desktop:quickchat:set-clickthrough` | 原生路径 | app/quick_chat.go |
| `quickChatContext` | `desktop:quickchat:context` | 同名引用 | app/quick_chat.go |
| `quickChatFocusInput` | `desktop:quickchat:focus-input` | 原生路径 | app/quick_chat.go |
| `quickChatClickThroughChanged` | `desktop:quickchat:clickthrough-changed` | 原生路径 | app/quick_chat.go |
| `quickChatSettings` | `desktop:quickchat:settings` | 同名引用 | app/provider.go |
| `setQuickChatSettings` | `desktop:quickchat:set-settings` | 同名引用 | app/quick_chat.go |
| `createTerminal` | `desktop:terminal:create` | 原生路径 | panels/terminal.go |
| `listTerminals` | `desktop:terminal:list` | 原生路径 | panels/terminal.go |
| `runInspectorCommand` | `desktop:inspector:command` | 未检出 | — |
| `writeTerminal` | `desktop:terminal:write` | 原生路径 | panels/terminal.go |
| `resizeTerminal` | `desktop:terminal:resize` | 原生路径 | panels/terminal.go |
| `disposeTerminal` | `desktop:terminal:dispose` | 原生路径 | panels/terminal.go |
| `terminalEvent` | `desktop:terminal:event` | 原生路径 | panels/terminal.go |
| `event` | `desktop:agent:event` | 同名引用 | webhost/host.go |
| `menuAction` | `desktop:menu:action` | 未检出 | — |
| `activitySummary` | `desktop:activity:summary` | 专用协议 | activity.summary · app/activity.go |
| `recipeSuggestions` | `desktop:recipe:suggestions` | 同名引用 | app/chat_notices.go |
| `recipeState` | `desktop:recipe:state` | 同名引用 | app/chat_notices.go |
| `skillCatalog` | `desktop:skill:catalog` | 同名引用 | settings/page_extensions.go |
| `skillImportExisting` | `desktop:skill:import-existing` | 同名引用 | settings/page_extensions.go |
| `skillFileRead` | `desktop:skill:file-read` | 同名引用 | settings/page_extensions.go |
| `skillVersion` | `desktop:skill:version` | 同名引用 | settings/page_extensions.go |
| `skillVersionUpdate` | `desktop:skill:version-update` | 同名引用 | settings/page_extensions.go |
| `skillVersionRollback` | `desktop:skill:version-rollback` | 同名引用 | settings/page_extensions.go |
| `skillOpenDirectory` | `desktop:skill:open-directory` | 同名引用 | settings/page_extensions.go |
| `skillSettings` | `desktop:skill:settings` | 专用协议 | composer.catalog · app/chatprefs.go |
| `pluginRegistry` | `desktop:plugin:registry` | 同名引用 | settings/page_extensions.go |
| `pluginCatalog` | `desktop:plugin:catalog` | 同名引用 | settings/page_extensions.go |
| `pluginRegistryRefresh` | `desktop:plugin:registry-refresh` | 同名引用 | settings/page_extensions.go |
| `pluginInstall` | `desktop:plugin:install` | 同名引用 | settings/page_extensions.go |
| `pluginSetEnabled` | `desktop:plugin:set-enabled` | 同名引用 | settings/page_extensions.go |
| `pluginSetSettings` | `desktop:plugin:set-settings` | 同名引用 | settings/page_extensions.go |
| `pluginUninstall` | `desktop:plugin:uninstall` | 同名引用 | settings/page_extensions.go |
| `pluginOpenDirectory` | `desktop:plugin:open-directory` | 同名引用 | settings/page_extensions.go |
| `mcpSnapshot` | `desktop:mcp:snapshot` | 同名引用 | app/capabilities.go |
| `mcpCatalog` | `desktop:mcp:catalog` | 未检出 | — |
| `mcpRefreshCatalog` | `desktop:mcp:catalog-refresh` | 同名引用 | settings/page_mcp.go |
| `mcpUpsertServer` | `desktop:mcp:server-upsert` | 同名引用 | settings/page_mcp.go |
| `mcpSetEnabled` | `desktop:mcp:server-enabled` | 同名引用 | settings/page_mcp.go |
| `mcpDeleteServer` | `desktop:mcp:server-delete` | 同名引用 | settings/page_mcp.go |
| `mcpTestServer` | `desktop:mcp:server-test` | 同名引用 | settings/page_mcp.go |
| `mcpReconnect` | `desktop:mcp:server-reconnect` | 同名引用 | settings/page_mcp.go |
| `mcpDetails` | `desktop:mcp:server-details` | 同名引用 | settings/page_mcp.go |
| `mcpLoginStart` | `desktop:mcp:login-start` | 同名引用 | settings/page_mcp.go |
| `mcpLoginFinish` | `desktop:mcp:login-finish` | 同名引用 | settings/page_mcp.go |
| `mcpLoginCancel` | `desktop:mcp:login-cancel` | 同名引用 | settings/page_mcp.go |
| `mcpLogout` | `desktop:mcp:logout` | 同名引用 | settings/page_mcp.go |
