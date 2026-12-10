// Application state (Svelte 5 runes). The project is owned by the frontend and
// autosaved as a session; secret variable values only ever live in the Rust backend
// (OS keychain) — the frontend can set, delete and check them, never read them.
import { ask, message, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { disposeModel } from "./monaco";
import { plural } from "./platform";
import type {
  AssertionResult, Environment, Interface, Operation, Project, ResponseData, SavedRequest, SecretBackend,
  UpdateStatus, VarBinding, Variable, WsdlEntry,
} from "./types";

export interface RunState {
  sending: boolean;
  callId?: string;
  response?: ResponseData;
  error?: string;
  results?: AssertionResult[];
}

const RECENT_KEY = "soap-client.recent";
const COLLAPSED_KEY = "soap-client.collapsed";
/** "off" when the user turned off checking requests against the WSDL (on by default). */
const SPEC_CHECK_KEY = "soap-client.spec-check";
/** projectId -> project file paths this machine has saved or knowingly opened. */
const TRUSTED_KEY = "soap-client.trusted-projects";
const PROJECT_FILTER = [{ name: "SOAP Client project", extensions: ["json"] }];

export const uid = () => crypto.randomUUID();

/** WSDLs sometimes ship placeholders like "[Endpoint URL]" instead of a real address. */
export const isHttpUrl = (s: string | undefined) => !!s && /^https?:\/\/\S+$/i.test(s.trim());

const emptyProject = (): Project => ({
  version: 1,
  id: uid(),
  name: "Untitled",
  variables: [],
  environments: [],
  activeEnvironment: null,
  wsdls: [],
  requests: [],
});

/** "project" for project-level variables, otherwise an environment id. */
export type Scope = "project" | string;

export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

export interface EffectiveVar {
  name: string;
  secret: boolean;
  value: string;
  scope: Scope;
  key: string;
}

/** A pending "move this literal into a secret variable" action. */
export interface SecretPrompt {
  suggestedName: string;
  value: string;
  /** Called with the placeholder (e.g. "{{password}}") once the secret is stored. */
  apply: (placeholder: string) => void;
}

const AUTOSAVE_MS = 700;
const KEYCHAIN_ACK = "soap-client.keychain-ack";

export class KeychainDeclined extends Error {
  constructor() {
    super("Access to secret storage was not allowed, so secret variables can't be used.");
  }
}

/** The explanatory note shown before the OS keychain is first used. */
export interface KeychainNotice {
  /** "consent" gates an action; "info" is just the note, reopened from the Variables dialog. */
  mode: "consent" | "info";
  resolve: (ok: boolean) => void;
}

export function basename(p: string) {
  return p.split(/[\\/]/).pop() || p;
}

class AppState {
  project = $state<Project>(emptyProject());
  path = $state<string | null>(null);
  dirty = $state(false);
  openTabs = $state<string[]>([]);
  /**
   * The preview tab: opened by browsing the sidebar and replaced by the next one opened
   * that way, until the request is edited, sent, or its tab double-clicked.
   */
  previewId = $state<string | null>(null);
  activeId = $state<string | null>(null);
  runs = $state<Record<string, RunState>>({});
  recent = $state<string[]>(JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"));
  importOpen = $state(false);
  /** Collapsed sidebar groups ("<projectId>|<wsdlId>/<interface>"); a view preference, kept out of the project. */
  collapsed = $state<Record<string, boolean>>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}"));
  /** Check requests against their WSDL while editing (a view preference, kept out of the project). */
  specCheck = $state(localStorage.getItem(SPEC_CHECK_KEY) !== "off");
  /** Id of the request whose "Duplicate" name dialog is open. */
  duplicating = $state<string | null>(null);
  varsOpen = $state(false);
  secretPrompt = $state<SecretPrompt | null>(null);
  secretBackend = $state<SecretBackend | null>(null);
  /** keychain key -> has a stored value */
  secretStatus = $state<Record<string, boolean>>({});
  keychainNotice = $state<KeychainNotice | null>(null);
  /** Shown in the corner: an available update, or the result of Check for Updates. */
  updateStatus = $state<UpdateStatus | null>(null);
  /** Request whose endpoint is being turned into a variable. */
  endpointPrompt = $state<string | null>(null);
  private consentPending: Promise<boolean> | null = null;
  /** Bumped on every edit; drives autosave. */
  revision = $state(0);
  restored = $state(false);
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  active = $derived(this.project.requests.find((r) => r.id === this.activeId) ?? null);
  activeEnvironment = $derived(
    this.project.environments.find((e) => e.id === this.project.activeEnvironment) ?? null,
  );

  /** Project variables overridden by the active environment's. */
  effectiveVars = $derived.by(() => {
    const out = new Map<string, EffectiveVar>();
    const add = (vars: Variable[], scope: Scope) => {
      for (const v of vars) {
        if (!VAR_NAME.test(v.name)) continue;
        out.set(v.name, { name: v.name, secret: v.secret, value: v.value, scope, key: this.secretKey(scope, v.name) });
      }
    };
    add(this.project.variables, "project");
    if (this.activeEnvironment) add(this.activeEnvironment.variables, this.activeEnvironment.id);
    return out;
  });

  markDirty() {
    this.dirty = true;
    this.revision++;
  }

  request(id: string) {
    return this.project.requests.find((r) => r.id === id);
  }

  /** Resolve the WSDL operation a saved request was created from. */
  operationOf(req: SavedRequest): { wsdl: WsdlEntry; iface: Interface; op: Operation } | null {
    const wsdl = this.project.wsdls.find((w) => w.id === req.wsdlId);
    const iface = wsdl?.document?.interfaces.find((i) => i.name === req.interfaceName);
    const op = iface?.operations.find((o) => o.name === req.operationName);
    return wsdl && iface && op ? { wsdl, iface, op } : null;
  }

  /**
   * Requests created before placeholder handling may hold a WSDL's non-URL address
   * (e.g. "[Endpoint URL]") as literal text; clear exactly those so the hint shows.
   */
  private clearPlaceholderEndpoints() {
    let changed = false;
    for (const r of this.project.requests) {
      const eps = this.operationOf(r)?.iface.endpoints ?? [];
      const ep = r.spec.endpoint.trim();
      if (ep && !isHttpUrl(ep) && eps.includes(ep)) {
        r.spec.endpoint = "";
        changed = true;
      }
    }
    if (changed) this.markDirty();
  }

  /** Display name of an interface (user label, or the binding name). */
  interfaceLabel(wsdlId: string, name: string) {
    return this.project.wsdls.find((w) => w.id === wsdlId)?.interfaceLabels?.[name] || name;
  }

  /** Set an interface's display name; empty (or the original name) resets it. */
  renameInterface(wsdlId: string, name: string, label: string) {
    const w = this.project.wsdls.find((x) => x.id === wsdlId);
    if (!w) return;
    const l = label.trim();
    const labels = (w.interfaceLabels ??= {});
    if (!l || l === name) delete labels[name];
    else labels[name] = l;
    this.markDirty();
  }

  private collapseKey(wsdlId: string, name: string) {
    return `${this.project.id}|${wsdlId}/${name}`;
  }

  isCollapsed(wsdlId: string, name: string) {
    return !!this.collapsed[this.collapseKey(wsdlId, name)];
  }

  toggleCollapsed(wsdlId: string, name: string) {
    this.setCollapsed(wsdlId, name, !this.isCollapsed(wsdlId, name));
  }

  setCollapsed(wsdlId: string, name: string, collapsed: boolean) {
    const k = this.collapseKey(wsdlId, name);
    if (collapsed) this.collapsed[k] = true;
    else delete this.collapsed[k];
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(this.collapsed));
  }

  setSpecCheck(on: boolean) {
    this.specCheck = on;
    localStorage.setItem(SPEC_CHECK_KEY, on ? "on" : "off");
  }

  requestsFor(wsdlId: string, ifaceName: string, opName: string) {
    return this.project.requests.filter(
      (r) => r.wsdlId === wsdlId && r.interfaceName === ifaceName && r.operationName === opName,
    );
  }

  // ---- requests & tabs ----

  newRequest(wsdl: WsdlEntry, iface: Interface, op: Operation) {
    const existing = this.requestsFor(wsdl.id, iface.name, op.name);
    let n = existing.length + 1;
    while (existing.some((r) => r.name === `Request ${n}`)) n++;
    // Reuse a templated endpoint ({{productDataUrl}}) from a sibling request, so new
    // requests follow the active environment instead of the WSDL's address.
    const templated = this.project.requests.find(
      (r) => r.wsdlId === wsdl.id && r.interfaceName === iface.name && r.spec.endpoint.includes("{{"),
    )?.spec.endpoint;
    const req: SavedRequest = {
      id: uid(),
      name: `Request ${n}`,
      wsdlId: wsdl.id,
      interfaceName: iface.name,
      operationName: op.name,
      spec: {
        endpoint: templated ?? iface.endpoints.find(isHttpUrl) ?? "",
        soapVersion: iface.soapVersion,
        soapAction: op.soapAction,
        body: op.sampleRequest,
        headers: [],
        auth: { kind: "none" },
        timeoutSecs: 60,
        acceptInvalidCerts: false,
      },
      assertions: [],
    };
    this.project.requests.push(req);
    this.markDirty();
    this.openRequest(req.id);
    return req;
  }

  /** "+" in the tab bar: another request for the active tab's operation. */
  newRequestLikeActive() {
    const cur = this.active && this.operationOf(this.active);
    if (cur) this.newRequest(cur.wsdl, cur.iface, cur.op);
  }

  /**
   * Show a request in a tab. With `preview`, it takes the place of the current preview tab
   * (if any) instead of adding one. A request that already has a tab just becomes active.
   */
  openRequest(id: string, { preview = false } = {}) {
    if (!this.openTabs.includes(id)) {
      const slot = preview && this.previewId ? this.openTabs.indexOf(this.previewId) : -1;
      if (slot >= 0) this.openTabs[slot] = id;
      else this.openTabs.push(id);
      if (preview) this.previewId = id;
    }
    this.activeId = id;
  }

  /** Turn a preview tab into a normal one. */
  keepOpen(id: string) {
    if (this.previewId === id) this.previewId = null;
  }

  closeTab(id: string) {
    const i = this.openTabs.indexOf(id);
    if (i < 0) return;
    if (this.previewId === id) this.previewId = null;
    this.openTabs.splice(i, 1);
    if (this.activeId === id) this.activeId = this.openTabs[Math.min(i, this.openTabs.length - 1)] ?? null;
  }

  /** Validation message for a proposed name, or null if it is fine. */
  nameError(req: SavedRequest, name: string): string | null {
    const n = name.trim();
    if (!n) return "Name cannot be empty";
    const clash = this.requestsFor(req.wsdlId, req.interfaceName, req.operationName).some((r) => r.name === n);
    return clash ? `"${n}" already exists for ${req.operationName}` : null;
  }

  /** Copy a request (body, headers, auth, assertions) under a new name and open it. */
  duplicateRequest(id: string, name: string) {
    const src = this.request(id);
    if (!src || this.nameError(src, name)) return;
    const copy: SavedRequest = {
      ...structuredClone($state.snapshot(src)),
      id: uid(),
      name: name.trim(),
    };
    copy.assertions = copy.assertions.map((a) => ({ ...a, id: uid() }));
    const i = this.project.requests.findIndex((r) => r.id === id);
    this.project.requests.splice(i + 1, 0, copy);
    this.markDirty();
    this.openRequest(copy.id);
  }

  async deleteRequest(id: string) {
    const req = this.request(id);
    if (!req) return;
    if (!(await ask(`Delete "${req.operationName} · ${req.name}"? This can't be undone.`, { title: "Delete request", kind: "warning" })))
      return;
    this.closeTab(id);
    this.project.requests = this.project.requests.filter((r) => r.id !== id);
    delete this.runs[id];
    disposeModel(id);
    this.markDirty();
  }

  // ---- WSDLs ----

  async importWsdl(source: string) {
    const entry = await api.importWsdl(source);
    this.project.wsdls.push(entry);
    if (this.project.name === "Untitled" && this.project.wsdls.length === 1) {
      this.project.name = entry.document?.interfaces[0]?.name.replace(/Soap(12)?$/, "") || "Untitled";
    }
    this.markDirty();
  }

  async removeWsdl(id: string) {
    const w = this.project.wsdls.find((x) => x.id === id);
    if (!w) return;
    const reqs = this.project.requests.filter((r) => r.wsdlId === id);
    const extra = reqs.length ? ` and its ${plural(reqs.length, "saved request")}` : "";
    if (!(await ask(`Remove ${basename(w.source)}${extra} from the project? This can't be undone.`, { title: "Remove WSDL", kind: "warning" })))
      return;
    for (const r of reqs) {
      this.closeTab(r.id);
      delete this.runs[r.id];
      disposeModel(r.id);
    }
    this.project.requests = this.project.requests.filter((r) => r.wsdlId !== id);
    this.project.wsdls = this.project.wsdls.filter((x) => x.id !== id);
    this.markDirty();
  }

  // ---- sending ----

  async send(id: string) {
    const req = this.request(id);
    if (!req || this.runs[id]?.sending) return;
    this.keepOpen(id);
    const callId = uid();
    const specText = JSON.stringify(req.spec);
    const usedSecrets = [...this.effectiveVars.values()].filter(
      (v) => v.secret && specText.match(new RegExp(`\\{\\{\\s*${v.name.replace(/[.]/g, "\\.")}\\s*\\}\\}`)),
    );
    if (usedSecrets.length && !(await this.ensureKeychainConsent())) {
      this.runs[id] = { sending: false, error: new KeychainDeclined().message };
      return;
    }
    this.runs[id] = { ...this.runs[id], sending: true, callId, error: undefined };
    try {
      const response = await api.sendRequest(callId, $state.snapshot(req.spec), this.bindings());
      const enabled = req.assertions.filter((a) => a.enabled);
      const results = enabled.length ? await api.runAssertions($state.snapshot(enabled), response) : [];
      this.runs[id] = { sending: false, response, results };
    } catch (e) {
      this.runs[id] = { sending: false, error: this.explainSendError(String(e), usedSecrets) };
    }
  }

  /** A defined secret with no stored value is reported as undefined by the backend; say what to do. */
  private explainSendError(msg: string, usedSecrets: EffectiveVar[]) {
    if (!msg.startsWith("Undefined variable")) return msg;
    const unset = usedSecrets.filter((v) => msg.includes(`{{${v.name}}}`));
    if (!unset.length) return msg;
    for (const v of unset) this.secretStatus[v.key] = false;
    const names = unset.map((v) => `{{${v.name}}}`).join(", ");
    const one = unset.length === 1;
    const hint = `${names} ${one ? "is a secret variable" : "are secret variables"} with no value yet: open Variables & Environments and type a value next to ${one ? "it" : "them"}.`;
    // Only secrets missing: the hint says it all. Otherwise keep the full list too.
    const total = (msg.match(/\{\{/g) ?? []).length;
    return total === unset.length ? hint : `${msg} ${hint}`;
  }

  async cancel(id: string) {
    const callId = this.runs[id]?.callId;
    if (callId) await api.cancelRequest(callId);
  }

  /** Re-evaluate assertions against the last response (after editing them). */
  async rerunAssertions(id: string) {
    const req = this.request(id);
    const run = this.runs[id];
    if (!req || !run?.response) return;
    const enabled = req.assertions.filter((a) => a.enabled);
    run.results = enabled.length ? await api.runAssertions($state.snapshot(enabled), $state.snapshot(run.response)) : [];
  }

  // ---- project files ----

  private async confirmDiscard() {
    return !this.dirty || (await ask("You have unsaved changes. Discard them?", { title: "Unsaved changes", kind: "warning" }));
  }

  private reset(project: Project, path: string | null) {
    for (const r of this.project.requests) disposeModel(r.id);
    this.project = project;
    this.path = path;
    this.dirty = false;
    this.openTabs = [];
    this.previewId = null;
    this.activeId = null;
    this.runs = {};
    this.secretStatus = {};
    this.revision++;
  }

  async newProject() {
    if (await this.confirmDiscard()) this.reset(emptyProject(), null);
  }

  async openProject(path?: string) {
    if (!(await this.confirmDiscard())) return;
    const chosen = path ?? (await openDialog({ filters: PROJECT_FILTER, multiple: false, directory: false }));
    if (!chosen) return;
    try {
      let project = await api.openProject(chosen);
      // Secrets are keyed by project id. A file that isn't known to be yours but reuses
      // the id of a project with stored secrets could send them to its own endpoints.
      if (!this.isTrusted(project.id, chosen) && (await api.secretProjectHas(project.id))) {
        const mine = await ask(
          `"${basename(chosen)}" has the same project ID as a project whose secrets are saved on this computer.\n\n` +
            "If it's your own file (for example, moved or copied), use your saved secrets. " +
            "If it came from someone else, open it without them: a shared file could send your passwords to its own servers.",
          { title: "Use saved secrets?", kind: "warning", okLabel: "It's my project", cancelLabel: "Open without secrets" },
        );
        if (!mine) project = { ...project, id: uid() };
      }
      this.trust(project.id, chosen);
      this.reset(project, chosen);
      this.clearPlaceholderEndpoints();
      this.remember(chosen);
      if (project.requests[0]) this.openRequest(project.requests[0].id, { preview: true });
    } catch (e) {
      await message(String(e), { title: "Could not open project", kind: "error" });
      if (path) this.forget(path);
    }
  }

  /** Replace the project with the built-in sample (unsaved, so Save asks where to put it). */
  async openSample() {
    if (!(await this.confirmDiscard())) return;
    try {
      const project = await api.sampleProject();
      this.reset(project, null);
      const first = project.requests[0];
      if (first) this.openRequest(first.id);
    } catch (e) {
      await message(String(e), { title: "Could not open the sample project", kind: "error" });
    }
  }

  async save(saveAs = false) {
    let path = this.path;
    if (!path || saveAs) {
      path = await saveDialog({
        filters: PROJECT_FILTER,
        defaultPath: `${this.project.name.replace(/[^\w.-]+/g, "-")}.soapproj.json`,
      });
      if (!path) return false;
    }
    try {
      await api.saveProject(path, $state.snapshot(this.project));
      this.trust(this.project.id, path);
      this.path = path;
      this.dirty = false;
      this.remember(path);
      return true;
    } catch (e) {
      await message(String(e), { title: "Could not save project", kind: "error" });
      return false;
    }
  }

  private trustedMap(): Record<string, string[]> {
    try {
      return JSON.parse(localStorage.getItem(TRUSTED_KEY) ?? "{}");
    } catch {
      return {};
    }
  }

  private isTrusted(id: string, path: string) {
    return this.trustedMap()[id]?.includes(path) ?? false;
  }

  private trust(id: string, path: string) {
    const map = this.trustedMap();
    map[id] = [...new Set([...(map[id] ?? []), path])];
    localStorage.setItem(TRUSTED_KEY, JSON.stringify(map));
  }

  private remember(path: string) {
    this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, 8);
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
  }

  private forget(path: string) {
    this.recent = this.recent.filter((p) => p !== path);
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
  }

  // ---- variables, environments & secrets ----

  secretKey(scope: Scope, name: string) {
    return `${this.project.id}:${scope}:${name}`;
  }

  varsOf(scope: Scope): Variable[] {
    if (scope === "project") return this.project.variables;
    return this.project.environments.find((e) => e.id === scope)?.variables ?? [];
  }

  scopeName(scope: Scope) {
    return scope === "project" ? "Project" : (this.project.environments.find((e) => e.id === scope)?.name ?? "?");
  }

  /** What the backend needs to resolve {{vars}} for a send. */
  bindings(): VarBinding[] {
    return [...this.effectiveVars.values()].map((v) =>
      v.secret ? { name: v.name, secretKey: v.key } : { name: v.name, value: v.value },
    );
  }

  async refreshSecretStatus() {
    const keys: string[] = [];
    for (const scope of ["project", ...this.project.environments.map((e) => e.id)])
      for (const v of this.varsOf(scope)) if (v.secret) keys.push(this.secretKey(scope, v.name));
    if (!keys.length) return; // status never reads secret data, so it never prompts
    try {
      const status = await api.secretStatus(keys);
      keys.forEach((k, i) => (this.secretStatus[k] = status[i]));
    } catch (e) {
      console.error(e);
    }
  }

  /** Resolve {{vars}} for display only (secrets masked); lists undefined names. */
  preview(text: string): { text: string; missing: string[] } {
    const missing: string[] = [];
    const out = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g, (whole, name: string) => {
      const v = this.effectiveVars.get(name);
      if (!v) {
        if (!missing.includes(name)) missing.push(name);
        return whole;
      }
      return v.secret ? "••••••" : v.value;
    });
    return { text: out, missing };
  }

  /** e.g. "ProductDataServiceBinding" -> "productDataUrl". */
  suggestEndpointVarName(req: SavedRequest) {
    const base = req.interfaceName.replace(/(Service)?(Binding|Soap12|Soap|Port|HttpGet|HttpPost)*$/i, "") || "service";
    const name = `${base[0].toLowerCase()}${base.slice(1)}Url`.replace(/[^A-Za-z0-9_.-]/g, "");
    return VAR_NAME.test(name) ? name : "serviceUrl";
  }

  /**
   * Store a literal endpoint as a plain variable in `scope` and point requests at it.
   * With `applyToAll`, every request using the same URL is updated. Returns how many changed.
   */
  endpointToVariable(reqId: string, name: string, scope: Scope, applyToAll: boolean): number {
    const req = this.request(reqId);
    if (!req) return 0;
    const url = req.spec.endpoint.trim();
    const list = this.varsOf(scope);
    const existing = list.find((v) => v.name === name);
    if (existing?.secret) throw new Error(`"${name}" is a secret variable in ${this.scopeName(scope)}; pick another name.`);
    if (existing) existing.value = url;
    else list.push({ name, value: url, secret: false });
    const targets = applyToAll ? this.project.requests.filter((r) => r.spec.endpoint.trim() === url) : [req];
    for (const t of targets) t.spec.endpoint = `{{${name}}}`;
    this.markDirty();
    return targets.length;
  }

  // ---- keychain consent ----

  keychainAcknowledged() {
    return !this.secretBackend?.persistent || localStorage.getItem(KEYCHAIN_ACK) === "1";
  }

  /** Show the keychain note once before the first keychain access. False if the user cancels. */
  ensureKeychainConsent(): Promise<boolean> {
    if (this.keychainAcknowledged()) return Promise.resolve(true);
    this.consentPending ??= new Promise<boolean>((resolve) => {
      this.keychainNotice = {
        mode: "consent",
        resolve: (ok) => {
          if (ok) localStorage.setItem(KEYCHAIN_ACK, "1");
          this.keychainNotice = null;
          this.consentPending = null;
          resolve(ok);
        },
      };
    });
    return this.consentPending;
  }

  showKeychainInfo() {
    this.keychainNotice = { mode: "info", resolve: () => (this.keychainNotice = null) };
  }

  private async requireKeychain() {
    if (!(await this.ensureKeychainConsent())) throw new KeychainDeclined();
  }

  async setSecretValue(scope: Scope, name: string, value: string) {
    const key = this.secretKey(scope, name);
    await this.requireKeychain();
    await api.secretSet(key, value);
    this.secretStatus[key] = true;
  }

  /** Toggle a variable between plain and secret, moving its value accordingly. */
  async setSecret(scope: Scope, v: Variable, secret: boolean) {
    if (v.secret === secret) return;
    await this.requireKeychain();
    const key = this.secretKey(scope, v.name);
    if (secret) {
      if (v.value) await this.setSecretValue(scope, v.name, v.value);
      v.value = "";
    } else {
      await this.requireKeychain();
      await api.secretDelete([key]);
      delete this.secretStatus[key];
    }
    v.secret = secret;
    this.markDirty();
  }

  async renameVariable(scope: Scope, v: Variable, name: string) {
    if (name === v.name) return;
    if (v.secret) {
      const from = this.secretKey(scope, v.name);
      const to = this.secretKey(scope, name);
      await this.requireKeychain();
      await api.secretRename(from, to);
      this.secretStatus[to] = this.secretStatus[from] ?? false;
      delete this.secretStatus[from];
    }
    v.name = name;
    this.markDirty();
  }

  async removeVariable(scope: Scope, v: Variable) {
    if (v.secret) {
      await this.requireKeychain();
      await api.secretDelete([this.secretKey(scope, v.name)]);
    }
    const list = this.varsOf(scope);
    list.splice(list.indexOf(v), 1);
    this.markDirty();
  }

  addEnvironment(name: string) {
    const env: Environment = { id: uid(), name, variables: [] };
    this.project.environments.push(env);
    this.markDirty();
    return env;
  }

  async removeEnvironment(id: string) {
    const env = this.project.environments.find((e) => e.id === id);
    if (!env) return;
    if (!(await ask(`Delete environment "${env.name}" and its ${plural(env.variables.length, "variable")}? This can't be undone.`, { title: "Delete environment", kind: "warning" })))
      return false;
    const keys = env.variables.filter((v) => v.secret).map((v) => this.secretKey(id, v.name));
    if (keys.length) {
      await this.requireKeychain();
      await api.secretDelete(keys);
    }
    this.project.environments = this.project.environments.filter((e) => e.id !== id);
    if (this.project.activeEnvironment === id) this.project.activeEnvironment = null;
    this.markDirty();
    return true;
  }

  setActiveEnvironment(id: string | null) {
    this.project.activeEnvironment = id;
    this.markDirty();
  }

  /** Store `value` as secret variable `name` in `scope` (creating or updating it). */
  async storeSecretVariable(scope: Scope, name: string, value: string) {
    await this.requireKeychain(); // before touching the project, so Cancel changes nothing
    const list = this.varsOf(scope);
    let v = list.find((x) => x.name === name);
    if (!v) {
      list.push({ name, value: "", secret: true });
      v = list[list.length - 1];
    } else if (!v.secret) {
      v.secret = true;
      v.value = "";
    }
    await this.setSecretValue(scope, name, value);
    this.markDirty();
  }

  // ---- session autosave ----

  async restoreSession() {
    try {
      this.secretBackend = await api.secretBackend();
      const s = await api.sessionLoad();
      if (s) {
        this.project = s.project;
        this.path = s.path;
        this.dirty = s.dirty;
        const ids = new Set(s.project.requests.map((r) => r.id));
        this.openTabs = s.openTabs.filter((id) => ids.has(id));
        this.activeId = s.activeId && ids.has(s.activeId) ? s.activeId : (this.openTabs[0] ?? null);
        this.clearPlaceholderEndpoints();
      }
    } catch (e) {
      await message(String(e), { title: "Session not restored", kind: "warning" });
    } finally {
      this.restored = true;
    }
  }

  scheduleSave() {
    if (!this.restored) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveSessionNow(), AUTOSAVE_MS);
  }

  async saveSessionNow() {
    if (!this.restored) return;
    clearTimeout(this.saveTimer);
    try {
      await api.sessionSave({
        project: $state.snapshot(this.project),
        path: this.path,
        dirty: this.dirty,
        openTabs: $state.snapshot(this.openTabs),
        activeId: this.activeId,
      });
    } catch (e) {
      console.error("autosave failed", e);
    }
  }
}

export const app = new AppState();
