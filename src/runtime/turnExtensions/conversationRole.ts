import type { TurnExtension, TurnExtensionHost, TurnInfo, TurnPromptSections, TurnToolGate } from "../../agent/turnExtension.js";
import { filterPickerModelChoices } from "../../llm/ModelManager.js";
import { readPersonalMainPointer } from "../personalMain.js";
import {
  personalBusyRules, personalMainPrompt, personalToolGate, personalUnattendedRules, personalVoicePrompt, readPersonalRunSettings, type PersonalGrants
} from "../personalPolicy.js";
import { listPersonalRuns } from "../personalRuns.js";
import { projectHandoffRules } from "../projectHandoff.js";
import { readProjectMainPointer } from "../projectMain.js";
import { projectInstructionsPrompt, projectPreferenceRules, readProjectPreferences } from "../projectPreferences.js";
import { conversationAsks, listProjectWork, projectFileRules, projectMainPrompt, projectWorkGate, projectWorkRules, type ProjectWorkGrants } from "../projectWork.js";

/** 个人助手主对话、项目对话和它们派出的后台运行：各自的角色说明、规则和工具关口。 */
export class ConversationRoleExtension implements TurnExtension {
  /** 个人助手用户不在场的回合里批准过的「先问我」类别：本会话内 30 分钟不再问（例如后台运行批准付款后接着订）。 */
  private readonly personalGrants: PersonalGrants = new Map();
  private readonly projectWorkGrants: ProjectWorkGrants = new Set();

  constructor(private readonly host: TurnExtensionHost) {}

  /** 个人助手主对话和项目对话带各自的角色说明，项目里的会话都带你写的项目说明。读取指针失败按普通会话处理。 */
  async promptSections(): Promise<TurnPromptSections> {
    if (await this.isPersonalMain()) return { personalAssistantPrompt: personalMainPrompt() };
    return {
      personalAssistantPrompt: [
        await this.isProjectMain() ? projectMainPrompt() : undefined,
        projectInstructionsPrompt(readProjectPreferences(this.host.persistenceRoot()))
      ].filter(Boolean).join("\n\n") || undefined
    };
  }

  async turnRules(turn: TurnInfo): Promise<string | undefined> {
    // 心跳与自动回合都是用户不在场时运行，同样受个人助手的后台规则约束。
    if (turn.source !== undefined) {
      const personal = await readPersonalRunSettings(this.host.persistenceRoot(), turn.personalRun).catch(() => undefined);
      return personal && personalUnattendedRules(personal);
    }
    // 主对话的说话方式贴着新消息放；有后台运行在跑时还要先分流。
    return turn.emptyTurn ? undefined : await this.mainTurnRules();
  }

  toolGate(turn: TurnInfo): TurnToolGate | undefined {
    if (turn.projectWork) return async (toolName, _capability, args) => projectWorkGate(toolName, args, this.projectWorkGrants);
    if (turn.source === undefined) return undefined;
    return async (toolName, capability, args) =>
      await personalToolGate(this.host.persistenceRoot(), toolName, capability, args, this.personalGrants, turn.personalRun);
  }

  /** 贴在用户消息前的规则：个人助手主对话是怎么说话、还在跑的后台运行和有哪些项目，项目对话是项目里现有的事和你发过的文件。其它会话没有。 */
  private async mainTurnRules(): Promise<string | undefined> {
    const root = this.host.persistenceRoot();
    const sessionId = this.host.recorder().sessionId;
    if (!await this.isPersonalMain()) {
      if (!await this.isProjectMain()) return undefined;
      return [
        projectPreferenceRules(readProjectPreferences(root), filterPickerModelChoices(this.host.listModels())),
        projectWorkRules(await listProjectWork(root).catch(() => [])),
        projectFileRules(await conversationAsks(root, sessionId))
      ].filter(Boolean).join("\n\n");
    }
    const runs = await listPersonalRuns().catch(() => []);
    return [
      personalBusyRules(runs.filter(run => run.parentSessionId === sessionId)),
      await projectHandoffRules().catch(() => undefined),
      this.host.config().chat.companionEnabled ? personalVoicePrompt : undefined
    ].filter(Boolean).join("\n\n");
  }

  private async isPersonalMain(): Promise<boolean> {
    return await readPersonalMainPointer(this.host.persistenceRoot()).catch(() => undefined) === this.host.recorder().sessionId;
  }

  /** 分派工具只由 Runtime Host 提供；没有它的入口里，项目对话就是一条普通会话。 */
  private async isProjectMain(): Promise<boolean> {
    if (!this.host.hasTool("ProjectWork")) return false;
    return await readProjectMainPointer(this.host.persistenceRoot()).catch(() => undefined) === this.host.recorder().sessionId;
  }
}
