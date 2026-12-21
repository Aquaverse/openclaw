// Slice W1 wiring (Works): the Agent tools and the gateway methods. Task creation itself already carries the Work when
// `worksEnabled` is on (createTaskTools gets the flag), so there is no service object here. The Commitment layer (W2)
// sits on top of the Work layer, so its wiring hangs off this module and the host module needs no line of its own for it.
import type { OpenClawPluginApi } from "../api.js";
import {
  type CommitmentConfig,
  commitmentProtocols,
  registerCommitmentModule,
} from "./commitment-module.js";
import type { EventBridge } from "./events.js";
import type { TaskStore } from "./store/host.js";
import type { Principal } from "./store/types.js";
import { createWorkTools, WORK_TOOL_NAMES } from "./tools/work-tools.js";
import { createWorkRpcHandlers } from "./work-rpc.js";
import { NEXUS_WORK_PROTOCOL } from "./work/work-prompt.js";

export type WorkModuleParams = {
  api: OpenClawPluginApi;
  config: CommitmentConfig;
  getStore: () => Promise<TaskStore>;
  events: EventBridge;
  principalFor: (ctx?: {
    agentId?: string;
    accountId?: string;
    senderId?: string;
    requesterSenderId?: string;
  }) => Principal | undefined;
};

/** The model-facing protocol lines of the Work layer and the Commitment layer on top of it (empty when off). */
export function workProtocols(config: CommitmentConfig): string[] {
  return [
    ...(config.worksEnabled === true ? [NEXUS_WORK_PROTOCOL] : []),
    ...commitmentProtocols(config),
  ];
}

export function registerWorkModule(params: WorkModuleParams): void {
  const { api, config, getStore, events, principalFor } = params;
  if (config.worksEnabled !== true) {
    return;
  }
  registerCommitmentModule(params);
  api.registerTool(
    (ctx) => createWorkTools({ getStore, events, resolvePrincipal: principalFor }, ctx),
    { names: [...WORK_TOOL_NAMES], optional: true },
  );
  for (const [method, handler, scope] of createWorkRpcHandlers({
    logger: api.logger,
    getStore,
    events,
    resolvePrincipal: () => principalFor(),
  })) {
    api.registerGatewayMethod(method, handler, { scope });
  }
}
