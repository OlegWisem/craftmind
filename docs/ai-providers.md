# AI providers

Every bot selects its own model. `ai.model` is an opaque string passed to the configured provider, so it can be a hosted model, a local model, or a provider-qualified OpenCode model.

## OpenAI-compatible

```json
{"kind":"openai-compatible","endpoint":"https://api.openai.com/v1/chat/completions","model":"YOUR_MODEL","apiKeyEnv":"OPENAI_API_KEY"}
```

Set the environment variable in your terminal before starting the bot. For local models, use the local chat-completions URL and omit `apiKeyEnv` when no key is required. The endpoint must return a text message in `choices[0].message.content`. Model-specific API formats can use a module or command.

## OpenCode

```json
{"kind":"opencode","model":"provider/model"}
```

Install and authenticate the OpenCode CLI independently. CraftMind calls OpenCode in standalone JSON mode with tool permissions disabled. The optional OpenCode Go endpoint adapter supports `OPENCODE_GO_API_KEY` for the existing DeepSeek integration.

## Command and module

```json
{"kind":"command","model":"local-model","executable":"/path/to/your-model-wrapper","args":[]}
```

The executable receives the prompt via stdin and the model identifier via `CRAFTMIND_MODEL`. It outputs the model's response text to stdout. Execution has a timeout and uses no shell interpolation.

```json
{"kind":"module","model":"any-model","path":"examples/provider.mjs"}
```

Export an asynchronous default function accepting `{ prompt, model, signal }`. Return `{ message: string, usage?: { input_tokens, cached_input_tokens, output_tokens } }`. See [the example module](../examples/provider.mjs). A module can call any SDK or API or execute a local inference runtime. Keep private adapters under `profiles/` if they contain user-specific settings.

The planner validates structured JSON before dispatch. The selected provider receives persona and mission context. Player chat supplies conversation data only. Transport failures, timeouts and invalid responses trigger retry backoff. Safe maintenance and eligible saved tasks can continue during the outage. Recognized local orders and eligible configured projects also have local planning paths.

`status` exposes planner state and retry timing. A response must still match the active goal and control lease before it can schedule work at a safe checkpoint. The prepared `--planner-recovery` fixture injects transport failure, timeout, malformed output and a stale response after halt, then verifies a new valid plan. [Lab guide](../lab/README.md)

## Call limit

A profile limits AI calls with `maxCallsPerHour`. When it is not set, CraftMind allows 120 calls per hour so that a busy chat or a restart loop cannot spend without bound. Set the field to a larger number for heavy use.
