import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export type AIResult = {
  message: string;
  usage?: {
    input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
  };
};
export type AIRequest = { prompt: string; model: string; signal?: AbortSignal };
export type AIProvider = (request: AIRequest) => Promise<AIResult>;
export type AIConfig =
  | {
      kind: "openai-compatible";
      endpoint: string;
      model: string;
      apiKeyEnv?: string;
    }
  | { kind: "command"; executable: string; args?: string[]; model: string }
  | { kind: "module"; path: string; model: string }
  | { kind: "opencode"; model: string };

let active: AIProvider | undefined;
export function configuredProvider() {
  return active;
}
export function configureProvider(provider?: AIProvider) {
  active = provider;
}

export async function makeProvider(
  config: AIConfig,
): Promise<AIProvider | undefined> {
  if (config.kind === "opencode") return undefined; // Existing OpenCode adapter in brain.ts.
  if (config.kind === "openai-compatible") {
    const endpoint = new URL(config.endpoint);
    if (
      !["http:", "https:"].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password
    )
      throw Error(
        "AI endpoint must be an HTTP(S) URL without embedded credentials",
      );
    const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined;
    if (config.apiKeyEnv && !key)
      throw Error(
        `Missing AI credential environment variable ${config.apiKeyEnv}`,
      );
    return async ({ prompt, model, signal }) => {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: signal ?? AbortSignal.timeout(90000),
        headers: {
          "content-type": "application/json",
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          stream: false,
        }),
      });
      if (!response.ok) throw Error(`AI HTTP ${response.status}`);
      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      const message = data.choices?.[0]?.message?.content;
      if (typeof message !== "string")
        throw Error("AI response has no message");
      return {
        message,
        usage: data.usage && {
          input_tokens: data.usage.prompt_tokens ?? 0,
          cached_input_tokens:
            data.usage.prompt_tokens_details?.cached_tokens ?? 0,
          output_tokens: data.usage.completion_tokens ?? 0,
        },
      };
    };
  }
  if (config.kind === "command") {
    return ({ prompt, model, signal }) =>
      new Promise((ok, fail) => {
        const child = execFile(
          config.executable,
          config.args ?? [],
          {
            signal,
            timeout: 90000,
            maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env, CRAFTMIND_MODEL: model },
          },
          (error, stdout) =>
            error
              ? fail(Error(`AI command failed: ${error.code ?? "unknown"}`))
              : ok({ message: stdout.trim() }),
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end(prompt);
      });
  }
  if (config.kind === "module") {
    const module = await import(pathToFileURL(resolve(config.path)).href);
    if (typeof module.default !== "function")
      throw Error("AI module must export an async default function");
    const provider = module.default as AIProvider;
    return (request) => {
      const { signal } = request;
      signal?.throwIfAborted();
      if (!signal) return provider(request);
      return new Promise<AIResult>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(() => provider(request)).then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", abort));
      });
    };
  }
  throw Error("Unknown AI provider");
}
