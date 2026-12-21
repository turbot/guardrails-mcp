# Threat model

This file lists what `@turbot/guardrails-mcp` protects, where untrusted input enters it, and the control that holds each boundary. Use it as the checklist for a change: a change that weakens a control below needs a reason in its PR, and a change that adds a boundary adds a row here.

The server is a local process an MCP client starts over stdio. It holds one Guardrails access key and secret and calls one workspace's GraphQL API with them.

## Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Guardrails access key and secret (and the base64 `Basic` header built from them) | The client's `env` block, a `.env` (the launch directory's until #33, then the package's own), or the Turbot CLI credentials file (`~/.config/turbot/credentials.yml`) | They act as the user in the workspace, including running controls. |
| The workspace's data | Returned by the GraphQL API into tool results | Resources, policies and control state can be sensitive, and the model passes them to its provider. |
| The workspace itself | Reached through `guardrails_control_run`, the only tool that writes | A run changes control state in the workspace. |
| The host and its environment | The server process | Other secrets in the process environment and the user's files. |

## Boundaries and controls

Each row names a place untrusted input enters, the control that holds it, and the file that holds it. `Status` is `in place` on the base branch, or the open issue that adds the control.

### 1. The MCP client and the model writing tool arguments

The model chooses every tool argument, and it can be steered by text it read elsewhere. Treat each argument as untrusted.

| Control | Where | Status |
|---|---|---|
| Each tool's arguments are checked against its JSON schema before the handler runs | `src/tools/index.ts` | in place |
| `guardrails_query` and `guardrails_query_runnable` accept one operation and only a `query`: a document with `mutation` in it, or any other operation type, is refused before it is sent | `src/utils/graphqlValidation.ts` | in place |
| The only write is `guardrails_control_run`, which sends one fixed mutation with the control id as its only variable | `src/tools/guardrails_control_run.ts` | in place |
| Templates for `guardrails_process_template` render outside the server process: a short-lived child Node process under the permission model, with an empty environment and a time limit, and its output passes through credential redaction | `src/tools/guardrails_process_template.ts` | [#34](https://github.com/turbot/guardrails-mcp/issues/34) |

Until #34 lands, Nunjucks renders the template inside the server process. Nunjucks is not a sandbox, so a template the model writes can reach the process environment and the Node built-ins. Do not widen that tool, and do not add another that renders or evaluates model-written code in the process.

### 2. The launch directory's `.env`

The client starts the server in a directory the user may not have chosen, so a `.env` there is not the user's.

| Control | Where | Status |
|---|---|---|
| Credentials come only from the client's config (its `env` block) or the package's own `.env` beside `package.json`, never from the launch directory | `src/config/env.ts` | [#33](https://github.com/turbot/guardrails-mcp/issues/33) |
| When the client's environment sets any Turbot credential or profile variable under any alias, the `.env` supplies none | `src/config/credentialResolver.ts` | [#33](https://github.com/turbot/guardrails-mcp/issues/33) |

Until #33 lands, `dotenv.config()` reads `.env` from the launch directory and fills every variable the client left unset.

### 3. The Turbot CLI credentials file

| Control | Where | Status |
|---|---|---|
| The file is read only when a profile is named, and only that profile's `workspace`, `accessKey` and `secretKey` are used | `src/config/credentialResolver.ts` | in place |
| A parse failure reports only the error's code, line and column, never the quoted source line, and no parse warning is printed | `src/config/credentialResolver.ts` | [#35](https://github.com/turbot/guardrails-mcp/issues/35) |

Startup errors are thrown while the configuration is read, before the credentials the redactor needs are resolved, so they must never carry credential text.

### 4. The workspace's GraphQL responses

Responses carry text outsiders can set: resource titles, tags, control reasons and details. The model reads that text as if it were the user's, so it can carry instructions meant for the model.

| Control | Where | Status |
|---|---|---|
| Requests go to the one endpoint the credentials name, and a client built for a runnable query can add only query parameters to it | `src/utils/graphqlClient.ts` | in place |
| An endpoint that is not HTTPS draws a warning at startup | `src/utils/credentialRedaction.ts`, `src/index.ts` | in place |
| Error text from a failed request or a GraphQL `errors` array passes through credential redaction before it is returned or logged | `src/utils/graphqlClient.ts`, `src/utils/responseFormatter.mts` | in place |

Not controlled: data fields are returned as the workspace sent them, and are not redacted, because the user asked for them. The server cannot tell an instruction in a resource title from data, so the one limit on what an injected instruction can do is the tool set itself: it reads, and it runs one control by id.

### 5. The stderr log the client keeps

AI clients write a server's stderr to a per-server log file that outlasts the session.

| Control | Where | Status |
|---|---|---|
| Log output goes to stderr only, never to stdout, which carries the protocol | `src/services/pinoLogger.ts` | in place |
| The redactor replaces the access key, the secret and the encoded `Basic` header with `[REDACTED]`, in the error text of a failed request or a GraphQL `errors` array (boundary 4) | `src/utils/redact.ts`, `src/utils/credentialRedaction.ts` | in place |
| No startup error carries credential text (see boundary 3) | `src/config/credentialResolver.ts` | [#35](https://github.com/turbot/guardrails-mcp/issues/35) |

Not controlled: the logger itself does not redact, and other errors (the template tool's render and YAML errors, which can quote template text) are returned as they are. No open issue covers them; #34 redacts the template's output only. A change that logs or returns a value read from the environment or the credentials must redact it first.

The log level is `GUARDRAILS_MCP_LOG_LEVEL` (default `info`). At `debug`, queries, variables and results are logged, so a user must not leave it on for a shared log.

## What a change must hold

A pull request that touches one of these needs a test for the control it touches:

- Where credentials are read from, and the order they win in.
- Anything rendered or evaluated from a tool argument.
- What `validateReadOnlyGraphQLQuery` lets through, and any tool that sends a mutation.
- Any error, log line or tool output that could carry a credential or the text of the credentials file.

## Not modelled here

- The Guardrails workspace's own access control. The server holds what the user's key allows and no more.
- The MCP client's own handling of tool results and logs.
- The release pipeline and npm supply chain (`.github/workflows/`, `package-lock.json`).
