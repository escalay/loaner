// SPDX-License-Identifier: MIT
// The Agent window (unkernel-agent): a chat docked on the left that drives the
// machine through its own visible "agent" terminal tab. It reaches the page only
// through window.KW, wm.ts and termtabs.ts; no upstream file is changed for it
// beyond its launcher entry (apps/agents/agent.ts) and package.json.
import { machineTools, publishWebMcp } from "@unkernel-agent/agent";
import { AgentWindow } from "@unkernel-agent/agent-ui";
import { desktopMachine, type DesktopHost, type Machine } from "@unkernel-agent/machine";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppIcon, AppMeta } from "../apps/types.ts";
import { KW } from "../kw.ts";
import { CONSOLE_WIN, showTab } from "../termtabs.ts";
import { wm, wm$ } from "../wm.ts";
import "./agent.css";

export const AGENT_ICON: AppIcon = {
	svg: '<path fill="currentColor" fill-rule="evenodd" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3.5V18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm3.3 4.2-1.1 1.1L8.4 11l-2.2 1.7 1.1 1.1L10.6 11 7.3 8.2ZM12 12.5v1.6h5.5v-1.6H12Z"/>',
};
export const AGENT_COLORS: [string, string] = ["#f0a54a", "#5a2e06"];
export const AGENT: AppMeta = { id: "agent", title: "Agent", glyph: AGENT_ICON, colors: AGENT_COLORS };
export const AGENT_WIN = "app-agent";

const GAP = 8;
let machine: Promise<Machine & { readonly tab: number | null }> | null = null;
let host: HTMLElement | null = null;
let root: Root | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** window.KW's terminals and kernel exist only once the boot module runs. */
async function bootedHost(): Promise<DesktopHost> {
	while (!KW.ready || !KW.windows) await sleep(200);
	await KW.ready();
	return KW as unknown as DesktopHost;
}

function getMachine() {
	machine ??= bootedHost().then(async (kw) => {
		const m = (await desktopMachine(kw, { window: CONSOLE_WIN })) as Machine & { readonly tab: number | null };
		m.on((e) => {
			if (e.type === "run.start" && m.tab !== null) {
				document.documentElement.dataset.agentTab = String(m.tab);
				showTab(m.tab);
				wm.update(AGENT_WIN, { status: "busy" });
			}
			if (e.type === "run.end") {
				delete document.documentElement.dataset.agentTab;
				wm.update(AGENT_WIN, { status: undefined });
			}
		});
		// Any agent visiting the page (a browser's own, an extension) gets the same tools.
		publishWebMcp(machineTools(m));
		return m;
	});
	return machine;
}

const scheme = (): "light" | "dark" => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

/** The window's content: kept across close and reopen, so the chat survives both. */
function agentHost(): HTMLElement {
	if (host) return host;
	host = document.createElement("div");
	host.className = "kw-app agent-host";
	host.dataset.app = "agent";
	host.textContent = "Starting the machine…";
	root = createRoot(host);
	void getMachine().then((m) => {
		host!.textContent = "";
		root!.render(createElement(AgentWindow, { machine: m, openRouterKey: import.meta.env.VITE_OPENROUTER_KEY, colorScheme: scheme() }));
	});
	return host;
}

/** Where the content waits while its window is closed. */
function park(el: HTMLElement) {
	let lot = document.getElementById("agent-parking");
	if (!lot) {
		lot = document.createElement("div");
		lot.id = "agent-parking";
		lot.hidden = true;
		document.body.append(lot);
	}
	lot.append(el);
}

/** The chat on the left third, the console's Terminal window on the rest. */
function layout() {
	const { area, compact } = wm$.get();
	if (compact || !area.w) return {};
	const w = Math.max(360, Math.round(area.w / 3));
	wm.resize(CONSOLE_WIN, { x: w + GAP * 2, y: GAP, w: area.w - w - GAP * 3, h: area.h - GAP * 2 });
	return { x: GAP, y: GAP, w, h: area.h - GAP * 2 };
}

/** Opens the Agent window, or brings it to the front. */
export function openAgent(): void {
	if (wm.get(AGENT_WIN)) {
		wm.focus(AGENT_WIN);
		return;
	}
	wm.open({ id: AGENT_WIN, meta: AGENT, dockId: "dock-agent", content: agentHost(), minW: 340, minH: 320, ...layout(), onRelease: park });
}

/** Opens the Agent window once the machine is up, unless the page was loaded with ?agent=0. */
export function autoOpenAgent(): void {
	KW.agentMachine = getMachine; // for the browser tests, as kw.ts's other hooks
	if (new URLSearchParams(location.search).get("agent") === "0") return;
	void bootedHost().then(openAgent);
}
