export type EquationRenderMode = "unicode" | "svg";
export type ReasoningMode = "off" | "low" | "default";

export interface ProviderSettings {
  llm_provider: "local_llama" | "openai_compatible";
  llm_base_url: string;
  llm_model: string;
  llm_api_key: string;
  prep_reasoning_mode?: ReasoningMode;
  live_reasoning_mode?: ReasoningMode;
  llm_ctx_size?: number;

  vision_provider:
    | "local_llama_vision"
    | "openai_compatible_vision"
    | "gemini_free_vision";
  vision_base_url: string;
  vision_model: string;
  vision_api_key: string;

  stt_provider: "faster_whisper_cpu" | "openai_compatible_stt";
  stt_base_url: string;
  stt_model: string;
  stt_api_key: string;

  tts_provider: "piper_local" | "edge_tts" | "kokoro_local";
  piper_voice_en: string;
  piper_voice_ar: string;
  edge_voice_en: string;
  edge_voice_ar: string;
  kokoro_voice_en?: string;
}

export interface AppSettings {
  obsidian_vault_path: string;
  default_language: "en" | "ar-EG";
  llama_server_url: string;
  llama_server_exe: string;
  llama_model_path: string;
  llama_mmproj_path: string;
  enable_local_vision: boolean;
  llama_ctx_size: number;
  llama_gpu_layers: number;
  stt_cache_root: string;
  docling_cache_dir: string;
  piper_voices_dir: string;
  kokoro_models_dir?: string;
  equation_render_mode?: EquationRenderMode;
  providers: ProviderSettings;
}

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
  equation_render_mode?: EquationRenderMode;
}

export interface LlamaActionResponse {
  state:
    | "started"
    | "already_running_managed"
    | "already_running_external"
    | "stopped"
    | "not_running";
  pid: number | null;
  url: string;
  models: string[];
  detail: string;
}
