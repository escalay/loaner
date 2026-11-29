// SPDX-License-Identifier: MIT
// Agent (unkernel-agent): an AI agent that uses this machine, in a chat docked
// on the left. It types its commands into a terminal tab named "agent" that you
// can watch. The window itself is agent/agentwin.ts.
import { AGENT, AGENT_COLORS, AGENT_ICON, AGENT_WIN, autoOpenAgent, openAgent } from "../../agent/agentwin.ts";
import type { PageApp } from "../types.ts";

autoOpenAgent();

export default {
	kind: "page",
	...AGENT,
	desc: "An AI agent that uses this machine while you watch",
	win: AGENT_WIN,
	icon: AGENT_ICON,
	colors: AGENT_COLORS,
	open: openAgent,
} satisfies PageApp;
