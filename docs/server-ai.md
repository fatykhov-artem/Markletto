# Configuring the writing assistant

Quick Start needs no `.env`, provider or model download. Set one mode in the
environment or `.env` next to the Compose file, then recreate the app with
`docker compose up -d --wait`. Keep the same settings on all backend workers.
Source installations must apply `uv run --locked alembic upgrade head` before
starting the new version. Compose runs migrations automatically.

```env
MARKLETTO_AI_MODE=webllm
```

Default: [browser models](local-ai.md), no AI requests to Markletto. To hide
all AI entry points and disable both generation and the local worker, use:

```env
MARKLETTO_AI_MODE=disabled
```

Legacy `AI_ENABLED=false` overrides any mode. Neither mode needs provider
settings. In `server`, only the display name (default: model ID) is shown;
there is no model download, selection or WebGPU requirement.

## Before enabling server mode

Anyone with an anonymous editing session can spend the shared allowance.
Use a dedicated restricted API key, HTTPS for remote providers and provider
spending caps where available. Do not commit `.env`, publish resolved Compose
configuration or enable body/header logging in proxies or monitoring. Restrict
access to Docker and the server environment. Use the final API base URL,
not the `/chat/completions` endpoint; redirects are not followed.

Opening the panel, typing and selecting text do not send AI requests. On first
Send the editor asks for confirmation. Declining sends nothing. Acceptance
lasts until page reload. Each submission can include the instruction, article
title, selection, system prompt and up to 40 messages from this tab's current
conversation, **including earlier local exchanges**. Clear history before
sending if necessary. The backend forwards text to the configured endpoint;
check that provider's data retention policy. Markletto does not persist
prompts or responses on the server as chat history. Inserted text becomes
article content and is saved/published normally. Review it before publishing.

## Examples (choose one)

**Ollama**, already running with the selected model available, no billing:

```env
MARKLETTO_AI_MODE=server
MARKLETTO_AI_BASE_URL=http://host.docker.internal:11434/v1
MARKLETTO_AI_MODEL=llama3.2
MARKLETTO_AI_FREE=true
```

With Docker, `localhost` refers to the app container. Docker Desktop provides
`host.docker.internal`; on Linux add `extra_hosts: ["host.docker.internal:host-gateway"]`
to `services.app` in a Compose override if needed. Bind the model server to
an interface reachable from the container and firewall it from the public
Internet. On a shared Docker network use the service DNS name, e.g.
`http://ollama:11434/v1`. Outside Docker use `http://127.0.0.1:11434/v1`
when both programs run on the same host. Plain HTTP is for trusted private
networks only. `FREE=true` is only for genuinely unmetered keyless servers;
never use it for a gateway that pays for requests.

**DeepSeek**: create an API key in the [DeepSeek console](https://platform.deepseek.com/).
Replace the placeholder and check model availability and pricing. Set **both**
budget values for your limits and tariff; numbers below are illustrations,
not price estimates. Change `MARKLETTO_AI_MODEL` to e.g. `deepseek-v4-pro`
and adjust the optional display name to switch models.

```env
MARKLETTO_AI_MODE=server
MARKLETTO_AI_BASE_URL=https://api.deepseek.com
MARKLETTO_AI_API_KEY=YOUR_DEEPSEEK_API_KEY
MARKLETTO_AI_MODEL=deepseek-flash
MARKLETTO_AI_MODEL_NAME=DeepSeek Flash
MARKLETTO_AI_TIMEOUT_SECONDS=90
MARKLETTO_AI_MAX_OUTPUT_TOKENS=1024
MARKLETTO_AI_DAILY_BUDGET_USD=5
MARKLETTO_AI_MAX_REQUEST_USD=0.50
```

The official OpenAI Python client sends a Bearer token. Only direct
`api.deepseek.com` requests disable thinking. Only final `content` is used,
not `reasoning_content`. No provider-specific SDK is required.

**OpenAI** (select a model supporting Chat Completions with `max_tokens`):

```env
MARKLETTO_AI_MODE=server
MARKLETTO_AI_BASE_URL=https://api.openai.com/v1
MARKLETTO_AI_API_KEY=YOUR_OPENAI_KEY
MARKLETTO_AI_MODEL=gpt-4o-mini
MARKLETTO_AI_DAILY_BUDGET_USD=5
MARKLETTO_AI_MAX_REQUEST_USD=0.50
```

**OpenRouter**:

```env
MARKLETTO_AI_MODE=server
MARKLETTO_AI_BASE_URL=https://openrouter.ai/api/v1
MARKLETTO_AI_API_KEY=YOUR_OPENROUTER_KEY
MARKLETTO_AI_MODEL=openai/gpt-4o-mini
MARKLETTO_AI_DAILY_BUDGET_USD=5
MARKLETTO_AI_MAX_REQUEST_USD=0.50
```

**Custom OpenAI-compatible server or gateway** (including LiteLLM):

```env
MARKLETTO_AI_MODE=server
MARKLETTO_AI_BASE_URL=https://gateway.example.org/v1
MARKLETTO_AI_API_KEY=YOUR_GATEWAY_KEY
MARKLETTO_AI_MODEL=writing
MARKLETTO_AI_DAILY_BUDGET_USD=5
MARKLETTO_AI_MAX_REQUEST_USD=0.50
```

## Limits and accounting

All names below have the `MARKLETTO_AI_` prefix. The app rejects invalid
server configuration at startup. No provider connection is made at startup.

| Suffix | Default | Meaning |
| --- | ---: | --- |
| `REQUESTS_PER_MINUTE` | 10 | Shared PostgreSQL token buckets for each source IP and browser session; burst capacity half the rate, minimum one. Configure trusted proxy forwarding correctly. |
| `GLOBAL_REQUESTS_PER_MINUTE` | 30 | Installation-wide admissions in a rolling 60 seconds. |
| `MAX_CONCURRENT` | 2 | Shared active generation slots. Crashed workers' slots expire after the timeout plus 10 seconds. |
| `MAX_INPUT_BYTES` | 32768 | Combined UTF-8 message contents including history, title and system prompt. Clear history or shorten the selection on overflow. The normal JSON body limit also applies. |
| `MAX_OUTPUT_TOKENS` | 1024 | Provider `max_tokens`; truncated answers are not inserted. |
| `TIMEOUT_SECONDS` | 90 | Total upstream deadline, including streaming. No SDK retries. |
| `STREAM` | false | Request an SSE stream from the provider. The panel applies a complete answer in one editor operation in either mode. |
| `FREE` | false | Explicit unmetered keyless mode. Leave budgets and API key unset for this option. |
| `DAILY_BUDGET_USD` | 0 | Mandatory positive UTC daily ceiling unless free. |
| `MAX_REQUEST_USD` | 0 | Mandatory positive worst-case reservation, no larger than the daily ceiling, unless free. |
| `USD_PER_MILLION_TOKENS` | 0 | Optional conservative upper rate covering **every** input, output and reasoning token. Zero keeps the full reservation. |

Use USD with at most six fractional digits. Choose a reservation that covers
the largest allowed input (including tokenization and chat template overhead),
maximum output, reasoning, routing and all fees. Recalculate when changing
model, pricing or limits. When a token rate is supplied, startup rejects a
reservation below that rate times the maximum input bytes (one token per byte),
plus 32 framing tokens per allowed message (42 messages) and maximum output
tokens, divided by one million. This sanity check cannot cover arbitrary
provider templates or fees. If no reliable upper bound exists, do not enable
paid inference. A keyless metered gateway still requires both budget values.

PostgreSQL atomically reserves the maximum **before** dispatch, by UTC start
date, across sessions and processes. If insufficient funds remain, new requests
are blocked. Restarting or clearing cookies does not reset spend. With a trusted
rate and consistent final `usage`, Markletto charges total tokens at that rate,
rounded up to a microdollar. Streaming with a rate requires `include_usage`.
Leave the rate unset for unknown tariffs, fixed fees or unreliable usage.
Missing final usage, errors, disconnects and timeouts after dispatch retain the full reservation:
Stop closes the request but cannot guarantee the provider stops billing.
This is an admission limit, **not** a guarantee about external invoices.
Underestimated bounds or providers ignoring limits can result in higher charges.
