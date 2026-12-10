// Typed wrappers around the Tauri commands in src-tauri/src/commands.rs.
import { invoke } from "@tauri-apps/api/core";
import type {
  Assertion, AssertionResult, Issue, Project, RequestSpec, ResponseData, SecretBackend, Session, UpdateInfo, ValidationTarget,
  VarBinding, WsdlEntry,
} from "./types";

export const api = {
  importWsdl: (source: string) => invoke<WsdlEntry>("import_wsdl", { source }),
  sendRequest: (callId: string, spec: RequestSpec, vars: VarBinding[]) =>
    invoke<ResponseData>("send_request", { callId, spec, vars }),
  cancelRequest: (callId: string) => invoke<void>("cancel_request", { callId }),
  runAssertions: (assertions: Assertion[], response: ResponseData) =>
    invoke<AssertionResult[]>("run_assertions", { assertions, response }),
  formatXml: (xml: string) => invoke<string | null>("format_xml", { xml }),
  /** `varNames`: names of the defined variables (never values), to spot `{name}` typos. */
  validateRequest: (body: string, target: ValidationTarget | null, varNames: string[]) =>
    invoke<Issue[]>("validate_request", { body, target, varNames }),
  saveProject: (path: string, project: Project) => invoke<void>("save_project", { path, project }),
  openProject: (path: string) => invoke<Project>("open_project", { path }),
  sampleProject: () => invoke<Project>("sample_project"),

  sessionLoad: () => invoke<Session | null>("session_load"),
  sessionSave: (session: Session) => invoke<void>("session_save", { session }),

  secretBackend: () => invoke<SecretBackend>("secret_backend"),
  secretSet: (key: string, value: string) => invoke<void>("secret_set", { key, value }),
  secretDelete: (keys: string[]) => invoke<void>("secret_delete", { keys }),
  secretRename: (from: string, to: string) => invoke<void>("secret_rename", { from, to }),
  secretStatus: (keys: string[]) => invoke<boolean[]>("secret_status", { keys }),
  secretProjectHas: (projectId: string) => invoke<boolean>("secret_project_has", { projectId }),

  updateCheckAuto: () => invoke<UpdateInfo | null>("update_check_auto"),
  updateSkip: (version: string) => invoke<void>("update_skip", { version }),
  updateOpen: () => invoke<void>("update_open"),
};
