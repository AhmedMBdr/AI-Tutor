export interface AssetStatus {
  status: "ready" | "not_downloaded" | "missing" | "available_online";
  path?: string | null;
  detail?: string;
  install_command?: string | null;
}

export interface LlamaHealthStatus {
  status: "ok" | "unreachable";
  url: string;
  models: string[];
  managed: boolean;
  pid: number | null;
  detail: string;
}

export interface VaultHealthStatus {
  status: "unconfigured" | "valid" | "invalid";
  path: string;
  detail: string;
}

export interface ActiveProvidersSummary {
  llm: string;
  vision: string;
  stt: string;
  tts: string;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  backend_status: "ok";
  llama_server: LlamaHealthStatus;
  obsidian_vault: VaultHealthStatus;
  stt: Record<string, AssetStatus>;
  tts: Record<string, AssetStatus>;
  active_providers: ActiveProvidersSummary;
}
