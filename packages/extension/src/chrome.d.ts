// The slice of the Chrome extension API the relay uses. Declared here instead of depending on @types/chrome, so the
// extension's surface is visible in one file and stays small.
declare namespace chrome {
  export namespace runtime {
    function getManifest(): { version: string };
    function getURL(path: string): string;
    const lastError: { message?: string } | undefined;
  }
  export namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      pendingUrl?: string;
      title?: string;
      active: boolean;
      groupId: number;
      openerTabId?: number;
      windowId: number;
    }
    function create(options: { url: string; active: boolean }): Promise<Tab>;
    function get(tabId: number): Promise<Tab>;
    function remove(tabId: number): Promise<void>;
    function query(query: { groupId?: number }): Promise<Tab[]>;
    function group(options: { tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }): Promise<number>;
    const onRemoved: { addListener(listener: (tabId: number) => void): void };
    const onCreated: { addListener(listener: (tab: Tab) => void): void };
  }
  export namespace tabGroups {
    interface TabGroup {
      id: number;
      title?: string;
      windowId: number;
    }
    function query(query: { title?: string; windowId?: number }): Promise<TabGroup[]>;
    function update(groupId: number, properties: { title?: string; color?: string; collapsed?: boolean }): Promise<TabGroup>;
  }
  // `debugger` is a reserved word, so the namespace is declared under another name and exported as debugger.
  export namespace _debugger {
    interface Debuggee {
      tabId?: number;
      sessionId?: string;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand(target: Debuggee, method: string, params?: Record<string, unknown>): Promise<unknown>;
    const onEvent: { addListener(listener: (source: Debuggee, method: string, params?: Record<string, unknown>) => void): void };
    const onDetach: { addListener(listener: (source: Debuggee, reason: string) => void): void };
  }
  export { _debugger as debugger };
  export namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    function setTitle(details: { title: string }): Promise<void>;
  }
  export namespace alarms {
    function create(name: string, info: { periodInMinutes: number }): Promise<void>;
    const onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  }
}
