/* eslint-disable no-undef */
import f from "fixture-input";

const { project, session, model } = f;
const workspace = {
  project, sessions: [session], selectedSessionId: session.id, permissionMode: "ask",
  models: [model], pickerModels:[model], selectedModel:{...model,thinking:"high"},
  capabilityDefaults:{tools:"all",skills:"all"}, requiresModelConfiguration:false, connections: [], sessionRuntimes: {}, tools: [], skills: []
};
const bootstrap = {
  version:"fixture", projects:[project], sidebarSessions:[session], workspace,
  activeProjectId:project.id, selectedSessionId:session.id, activeView:"chat",
  sidebarWidth:f.sidebarWidth, filePanelWidth:f.filePanelWidth, themePreference:f.theme,
  fontPreference:{family:f.family,size:f.font}, chatResponse:{markdown:true,streaming:true},
  quickChatSettings:{autoHideOnBlur:false,injectScreenContext:false,clickThrough:false}
};
const doc = { session, liveEvents:[], events:[
  {type:"user_message",messageId:"m1",content:f.user,timestamp:session.updatedAt},
  {type:"assistant_message",messageId:"m2",content:f.assistant,timestamp:session.updatedAt}
]};
const answers = { commitSelection:null,recipeSuggestions:[],planProjection:null,bootstrap, openSession:doc, toolCatalog:[], skillCatalog:{skills:[]}, skillSettings:{activations:[]}, listProjectBranches:[], listSessionPage:{sessions:[session]}, personalSettings:{}, personalMain:null, remoteAccessStatus:{state:"disabled"}, browserEnvironments:[] };
window.biny = new Proxy({}, {get:(_,key) => key.startsWith("on") ? () => () => {} : async () => { if(key==="threadBriefRequest") throw Error("disabled in fixture"); if(!(key in answers))console.error("missing: "+key); return answers[key] }});
window.addEventListener("error", e => console.error(e.error?.stack));
window.addEventListener("unhandledrejection",e=>console.error(e.reason?.stack));
