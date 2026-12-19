export interface ScriptHeader {
  key: string;
  value: string;
  enabled: boolean;
  description?: string;
}

export interface ScriptRequest {
  method: string;
  url: string;
  body: string;
  headers: ScriptHeader[];
}

export interface ScriptResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  bodyText: string;
  timeMs: number;
}

export interface ScriptEnvWrite {
  key: string;
  value: string;
  secret: boolean;
}

export interface ScriptInput {
  code: string;
  variables: Record<string, string>;
  /** Keys whose values currently live in `.secrets.yaml`. */
  secretKeys: string[];
  request: ScriptRequest | null;
  response: ScriptResponse | null;
}

export interface ScriptOutput {
  ok: boolean;
  error?: string;
  logs: string[];
  envSets: ScriptEnvWrite[];
  envUnsets: string[];
  request?: ScriptRequest;
}