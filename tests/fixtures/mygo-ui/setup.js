/* eslint-disable no-undef */
import fixtures from "fixture-input";
const f = fixtures[location.search.slice(1)];

const { project, session, model } = f;
const workspace = {
  project,
  sessions: [session],
  selectedSessionId: session.id,
  permissionMode: "ask",
  models: [model],
  pickerModels: [model],
  selectedModel: { ...model, thinking: "high" },
  capabilityDefaults: { tools: "all", skills: "all" },
  requiresModelConfiguration: false,
  connections: [],
  sessionRuntimes: {},
  tools: [],
  skills: []
};
const bootstrap = {
  version: "fixture",
  projects: [project],
  sidebarSessions: [session],
  workspace,
  activeProjectId: project.id,
  selectedSessionId: session.id,
  activeView: "chat",
  sidebarWidth: f.sidebarWidth,
  filePanelWidth: f.filePanelWidth,
  themePreference: f.theme,
  fontPreference: { family: f.family, size: f.font },
  chatResponse: { markdown: true, streaming: true, singleDollarMath: true },
  quickChatSettings: { autoHideOnBlur: false, injectScreenContext: false, clickThrough: false }
};
const doc = { session, liveEvents: [], events: f.events };
const answers = {
  activitySummary: {},
  taskInspection: f.inspection,
  referenceDateDetail: f.dateDetail,
  commitSelection: null,
  recipeSuggestions: [],
  planProjection: null,
  bootstrap,
  openSession: doc,
  toolCatalog: [],
  skillCatalog: { skills: [] },
  skillSettings: { activations: [] },
  listProjectBranches: [],
  listSessionPage: { sessions: [session] },
  personalSettings: {},
  personalMain: null,
  remoteAccessStatus: { state: "disabled" },
  browserEnvironments: []
};
if (f.page) {
  bootstrap.personalMain = { projectId: project.id, sessionId: session.id };
  Object.assign(answers, f.answers);
  window.binyComputer = new Proxy(
    { onNavigate: () => () => {}, status: async () => answers.computerStatus, diagnostics: async () => answers.computerDiagnostics },
    { get: (api, key) => api[key] ?? (async () => { throw Error("unexpected control " + key); }) }
  );
}
window.biny = new Proxy(
  {},
  {
    get: (_, key) => {
      if (f.page && key === "onMenuAction") return (callback) => {
        window.fixtureMenu = callback;
        return () => {};
      };
      if (key.startsWith("on")) return () => () => {};
      return async () => {
        if (key === "referenceResolve" && f.reference) return f.reference;
        if (key === "threadBriefRequest") throw Error("disabled in fixture");
        if (!(key in answers)) console.error("missing: " + key);
        return answers[key];
      };
    }
  }
);
window.addEventListener("error", (e) => console.error(e.error?.stack));
window.addEventListener("unhandledrejection", (e) => console.error(e.reason?.stack));
