---
name: roark-cli
description: 'Command line interface for the Roark Analytics API, published as @roarkanalytics/cli. Use when calling the API from a shell, a script or a CI job: installing it, authenticating, and invoking operations.'
---

# roark CLI

Generated CLI for the Roark Analytics API. Prefer it over hand-written `curl`: it handles
authentication, retries and error reporting, and its command names are checked against
the spec.

## Install

```sh
npm install -g @roarkanalytics/cli
```

## Authenticate

Set `ROARK_API_BEARER_TOKEN`, or run `roark auth login`. Never pass a token
as a flag in a script: it lands in shell history and in the process table.

## Get started

`roark get-started` walks a person through the project, an agent, a caller, a scenario,
metrics, a saved run, and the run itself, writing one config-as-code YAML file per step
under `./roark` and applying the directory. It asks questions, so only suggest it to a
human at a terminal.
For your own setup work, write the config and run `roark config apply`, or use
`roark get-started --scaffold-only`, which prompts for nothing and calls no endpoint.
Config is YAML under `./roark` by default, or a single `roark.config.ts` with `--ts` when the
project has the SDK to import the typed `define*` helpers from.

## Shape of a command

```sh
roark <resource> [<sub-resource>...] <verb> [<id>...] [--flags]
```

Verbs are `list`, `get`, `create`, `update`, `delete`, plus a few genuinely different
operations (`run`, `start`, `lookup`, `promote`, `replace`). There is no `post`,
`put` or `retrieve`. Identifiers are positional; everything else is a flag.

## Rules

- Output is JSON on stdout and errors are on stderr. Pipe to `jq` freely.
- Exit codes: 0 ok, 1 API error, 2 usage, 3 auth, 4 not found, 5 connection.
- `delete` prompts unless `--yes` is given; always pass `--yes` in a script.
- A whole request body can be given with `--data @file.json` or on stdin, and
  individual flags override what it contains.
- Do not guess command names or flags. They are listed below; anything not listed
  is reachable through `roark api <method> <path>`.

## Commands

- `roark agent autoimprove-suite get <agent-id>` - Get an agent's Autoimprove suite
- `roark agent conversation create <agent-id> --data '{...}'` - Start a conversation with an agent
- `roark agent create --name <value> --endpoint.direction <value> --tts.provider <value> --tts.voice-id <value> --stt.provider <value> --stt.model <value> --llm.provider <value> --llm.model <value>` - Create an agent
- `roark agent delete <agent-id>` - Delete an agent
- `roark agent device-tool-list delete <agent-id>` - Remove an agent's device tools
- `roark agent device-tool-list get <agent-id>` - Get an agent's device tools
- `roark agent device-tool-list update <agent-id> --tools <value>` - Set an agent's device tools
- `roark agent draft create <agent-id>` - Start a draft
- `roark agent draft delete <agent-id>` - Discard the draft
- `roark agent draft get <agent-id>` - Get an agent's draft
- `roark agent draft publish <agent-id> --expected-revision <value>` - Publish the draft
- `roark agent draft update <agent-id> --settings <value>` - Edit the draft
- `roark agent endpoint create --direction <value> --agent-id <value>` - Create an agent endpoint
- `roark agent endpoint delete <endpoint-id>` - Delete an agent endpoint
- `roark agent endpoint get <endpoint-id>` - Get an agent endpoint
- `roark agent endpoint list` - List agent endpoints
- `roark agent endpoint update <endpoint-id>` - Update an agent endpoint
- `roark agent get <agent-id>` - Get an agent
- `roark agent list` - List agents
- `roark agent option list` - List agent options
- `roark agent prompt list <agent-id>` - List an agent's prompts
- `roark agent prompt update <agent-id> --prompt <value>` - Set an agent's prompt
- `roark agent prompt version list <agent-id> <prompt-id>` - List a prompt's versions
- `roark agent timeline get <agent-id>` - Get an agent's timeline
- `roark agent update <agent-id> --stt.provider <value> --stt.model <value> --llm.provider <value> --llm.model <value> --tts.provider <value> --tts.voice-id <value>` - Update an agent
- `roark agent version get <agent-id> <version-id>` - Get an agent version
- `roark agent version list <agent-id>` - List an agent's versions
- `roark agent version rollback <agent-id> <version-id>` - Roll an agent back to a version
- `roark agent-config get <key>` - Get a managed config
- `roark agent-config list` - List managed configs
- `roark agent-config promote <key>` - Promote staging to production
- `roark agent-config resolve <key>` - Resolve config for a session
- `roark agent-config staging delete <key>` - Discard the staging revision
- `roark agent-config update <key> --channel <value> --document <value>` - Write a config revision
- `roark analytics query --measures <value>` - Run an analytics query
- `roark analytics schema get` - Get the analytics schema
- `roark autoimprove job answer <job-id> --text <value>` - Answer Roark's question
- `roark autoimprove job cancel <job-id>` - Cancel an Autoimprove job
- `roark autoimprove job create --agent-id <value>` - Start an Autoimprove job
- `roark autoimprove job dismiss <job-id>` - Dismiss an Autoimprove job
- `roark autoimprove job get <job-id>` - Get an Autoimprove job
- `roark autoimprove job guidance send <job-id> --text <value>` - Guide a running Autoimprove job
- `roark autoimprove job list` - List Autoimprove jobs
- `roark autoimprove job promote <job-id>` - Promote an Autoimprove job to production
- `roark autoimprove job pull-request create <job-id>` - Open a pull request for an Autoimprove job
- `roark autoimprove job rollback <job-id>` - Roll back a promoted Autoimprove job
- `roark benchmark leaderboard get --suite <value>` - Get the benchmark leaderboard
- `roark benchmark metric list --suite <value>` - List benchmark metrics
- `roark benchmark suite list` - List benchmark suites
- `roark benchmark target get <target-key> --suite <value>` - Get a benchmark target
- `roark benchmark target history list <target-key> --suite <value>` - List a benchmark target's published generations
- `roark benchmark target score-sample list <target-key> --suite <value>` - List score samples for a target
- `roark call batch delete --call-ids <value>` - Delete calls in batch
- `roark call cost get <call-id>` - Get call cost
- `roark call create --recording-url <value> --started-at <value> --interface-type <value> --call-direction <value> --customer.phone-number-e164 <value>` - Create a call
- `roark call delete <call-id>` - Delete a call
- `roark call get <call-id>` - Get a call
- `roark call list` - List calls
- `roark call metric list <call-id>` - List call metrics
- `roark call property update <call-id> --properties <value>` - Update the properties of a call
- `roark call sentiment-run list <call-id>` - List call sentiment runs
- `roark call tool-invocation append <call-id> --tool-invocations <value>` - Append tool invocations to a call
- `roark call transcript get <call-id>` - Get call transcript
- `roark config apply [dir]` - Reconcile the project to a config directory (or bundle). Previews and confirms first.
- `roark config diff [dir]` - Preview the changes a config directory (or bundle) would make. No writes.
- `roark connections agent backfill cancel <connection-id> <backfill-id>` - Cancel a backfill
- `roark connections agent backfill create <connection-id> --max-calls <value>` - Import past calls
- `roark connections agent backfill list <connection-id>` - List backfills
- `roark connections agent create --data '{...}'` - Connect an agent
- `roark connections agent delete <connection-id>` - Disconnect an agent connection
- `roark connections agent discover --provider <value> --api-key <value>` - Discover agents with a platform API key
- `roark connections agent get <connection-id>` - Get an agent connection
- `roark connections agent list` - List agent connections
- `roark connections agent provider list` - List agent connection providers
- `roark connections agent update <connection-id> --data '{...}'` - Update an agent connection
- `roark connections calendar calendar list <connection-id>` - List calendars for bookable targets
- `roark connections calendar calendly-oauth start` - Start connecting a Calendly account
- `roark connections calendar check <connection-id>` - Check a calendar connection
- `roark connections calendar create --provider <value> --label <value> --api-key <value>` - Connect a calendar account
- `roark connections calendar delete <connection-id>` - Delete a calendar connection
- `roark connections calendar get <connection-id>` - Get a calendar connection
- `roark connections calendar google-oauth start` - Start connecting a Google Calendar
- `roark connections calendar list` - List calendar connections
- `roark connections calendar target create <connection-id> --name <value> --calendar-id <value> --duration-minutes <value>` - Create a bookable target
- `roark connections calendar target delete <connection-id> <target-id>` - Delete a bookable target
- `roark connections calendar target get <connection-id> <target-id>` - Get a bookable target
- `roark connections calendar target list <connection-id>` - List bookable targets
- `roark connections calendar target update <connection-id> <target-id>` - Update a bookable target
- `roark connections calendar update <connection-id>` - Update a calendar connection
- `roark connections mcp-server create --url <value> --label <value>` - Connect an MCP server
- `roark connections mcp-server delete <server-id>` - Disconnect an MCP server
- `roark connections mcp-server discover --url <value>` - Discover an MCP server
- `roark connections mcp-server get <server-id>` - Get an MCP server
- `roark connections mcp-server list` - List MCP servers
- `roark connections mcp-server refresh <server-id>` - Refresh an MCP server
- `roark connections mcp-server update <server-id>` - Update an MCP server
- `roark conversation get <conversation-id>` - Get a conversation
- `roark credential create --name <value>` - Create a personal API key
- `roark credential list` - List personal API keys
- `roark credential revoke <credential-id>` - Revoke a personal API key
- `roark customer attribute delete <customer-profile-id> <key>` - Clear a field on a customer
- `roark customer attribute unlock <customer-profile-id> <key>` - Unlock a field on a customer
- `roark customer attribute update <customer-profile-id> <key> --value <value>` - Set a field on a customer
- `roark customer conversation list <customer-profile-id>` - List a customer's conversations
- `roark customer delete <customer-profile-id>` - Erase a customer
- `roark customer field create --key <value> --label <value> --value-type <value> --extract <value>` - Create a customer field
- `roark customer field delete <key>` - Delete a customer field
- `roark customer field list` - List customer fields
- `roark customer field update <key>` - Update a customer field
- `roark customer get <customer-profile-id>` - Get a customer
- `roark customer list` - List customers
- `roark customer notes update <customer-profile-id> --notes <value>` - Update the notes on a customer
- `roark customer-flow create --data '{...}'` - Create a customer flow
- `roark customer-flow delete <flow-id>` - Delete a customer flow
- `roark customer-flow duplicate <flow-id>` - Duplicate a customer flow
- `roark customer-flow edge-case create <flow-id> --title <value>` - Add an edge case
- `roark customer-flow edge-case delete <flow-id> <edge-case-id>` - Remove an edge case
- `roark customer-flow edge-case promote <flow-id> <edge-case-id>` - Promote an edge case to the happy path
- `roark customer-flow edge-case update <flow-id> <edge-case-id>` - Update an edge case
- `roark customer-flow folder create --name <value>` - Create a customer flow folder
- `roark customer-flow folder delete <folder-id>` - Delete a customer flow folder
- `roark customer-flow folder list` - List customer flow folders
- `roark customer-flow folder update <folder-id>` - Update a customer flow folder
- `roark customer-flow get <flow-id>` - Get a customer flow
- `roark customer-flow graph replace <flow-id> --graph <value>` - Replace a scripted flow's steps
- `roark customer-flow happy-path update <flow-id>` - Update a flow's happy path
- `roark customer-flow list` - List customer flows
- `roark customer-flow update <flow-id> --off-script-policy.reaction <value> --off-script-policy.max-attempts <value> --off-script-policy.then <value>` - Update a customer flow
- `roark dashboard create --name <value>` - Create a dashboard
- `roark dashboard data get <dashboard-id>` - Get dashboard data
- `roark dashboard delete <dashboard-id>` - Delete a dashboard
- `roark dashboard get <dashboard-id>` - Get a dashboard
- `roark dashboard list` - List dashboards
- `roark dashboard update <dashboard-id>` - Update a dashboard
- `roark dashboard widget create <dashboard-id> --measures <value> --name <value>` - Add a widget
- `roark dashboard widget delete <dashboard-id> <widget-id>` - Remove a widget
- `roark dashboard widget update <dashboard-id> <widget-id> --measures <value> --name <value>` - Replace a widget
- `roark dashboard widget-data get <dashboard-id> <widget-id>` - Get widget data
- `roark health` - Get API health status
- `roark http-request-definition create --scope <value> --url <value>` - Create an HTTP request definition
- `roark http-request-definition get <definition-id>` - Get an HTTP request definition
- `roark http-request-definition list` - List HTTP request definitions
- `roark http-request-definition update <definition-id>` - Update an HTTP request definition
- `roark knowledge-base create --name <value> --source-type <value>` - Create a knowledge base
- `roark knowledge-base delete <knowledge-base-id>` - Delete a knowledge base
- `roark knowledge-base get <knowledge-base-id>` - Get a knowledge base
- `roark knowledge-base list` - List knowledge bases
- `roark knowledge-base update <knowledge-base-id>` - Update a knowledge base
- `roark live-report create --name <value> --notifications.email <value> --notifications.slack <value>` - Create a live report
- `roark live-report delete <report-id>` - Delete a live report
- `roark live-report document get <report-id> <document-id>` - Get a report document
- `roark live-report document list <report-id>` - List report documents
- `roark live-report get <report-id>` - Get a live report
- `roark live-report list` - List live reports
- `roark live-report run <report-id>` - Generate a live report document
- `roark live-report update <report-id> --notifications.email <value> --notifications.slack <value>` - Update a live report
- `roark metric collection-job cancel <job-id>` - Cancel a metric collection job
- `roark metric collection-job create` - Create and run a metric collection job
- `roark metric collection-job estimate` - Estimate a metric collection job
- `roark metric collection-job get <job-id>` - Get a metric collection job
- `roark metric collection-job list` - List metric collection jobs
- `roark metric definition create --data '{...}'` - Create a metric definition
- `roark metric definition list` - List metric definitions
- `roark metric definition update <id-or-slug> --http-request.url <value>` - Update a metric definition
- `roark metric policy create --name <value> --modality <value> --metrics <value>` - Create a metric policy
- `roark metric policy delete <policy-id>` - Delete a metric policy
- `roark metric policy get <policy-id>` - Get a metric policy
- `roark metric policy list` - List metric policies
- `roark metric policy update <policy-id>` - Update a metric policy
- `roark metric pronunciation-list create --name <value> --language <value>` - Create a pronunciation list
- `roark metric pronunciation-list delete <list-id>` - Delete a pronunciation list
- `roark metric pronunciation-list entries replace <list-id> --entries <value>` - Replace the words of a pronunciation list
- `roark metric pronunciation-list get <list-id>` - Get a pronunciation list
- `roark metric pronunciation-list list` - List pronunciation lists
- `roark metric pronunciation-list update <list-id>` - Update a pronunciation list
- `roark metric variant create <id-or-slug> --name <value>` - Create a metric variant
- `roark metric variant delete <id-or-slug> <variant-id>` - Delete a metric variant
- `roark metric variant get <id-or-slug> <variant-id>` - Get a metric variant
- `roark metric variant list <id-or-slug>` - List a metric's variants
- `roark metric variant update <id-or-slug> <variant-id>` - Update a metric variant
- `roark metric voice-compliance get` - Get voice compliance jurisdictions
- `roark metric voice-compliance update --jurisdictions <value>` - Set voice compliance jurisdictions
- `roark model-migration cancel <migration-id>` - Stop a model migration
- `roark model-migration continue <migration-id>` - Continue a model migration
- `roark model-migration create --replay-set-id <value> --current-model <value> --candidates <value> --platform-answers <value> --platform-answers.api-family-may-change <value> --platform-answers.reasoning-effort-per-prompt <value> --name <value> --no-caller-details-confirmed <value> --spend-cap-usd-micros <value>` - Start a model migration
- `roark model-migration download get <migration-id> <kind>` - Get a link to a model migration result's download
- `roark model-migration estimate --replay-set-id <value> --current-model <value> --candidates <value> --platform-answers <value> --platform-answers.api-family-may-change <value> --platform-answers.reasoning-effort-per-prompt <value>` - Estimate a model migration
- `roark model-migration finish <migration-id>` - Finish a model migration with what it has
- `roark model-migration get <migration-id>` - Get a model migration
- `roark model-migration list` - List model migrations
- `roark model-migration model list` - List the models a migration can use
- `roark model-migration question answer <migration-id> <question-id> --result-version <value>` - Answer an open question of a model migration
- `roark model-migration question clear <migration-id> <question-id>` - Take back the answer to an open question of a model migration
- `roark model-migration replay-set create --name <value> --byte-count <value>` - Start an upload of recorded requests
- `roark model-migration replay-set get <replay-set-id>` - Get a set of recorded requests
- `roark model-migration replay-set list` - List sets of recorded requests
- `roark model-migration replay-set submit <replay-set-id>` - Submit an uploaded file of recorded requests
- `roark model-migration spend-cap update <migration-id> --spend-cap-usd-micros <value>` - Change the spending cap of a model migration
- `roark phone-number allowance get` - Get the phone number allowance
- `roark phone-number available list` - Search available phone numbers
- `roark phone-number create` - Buy a phone number
- `roark phone-number delete <phone-number-id>` - Release a phone number
- `roark phone-number end-user create --country <value> --identity <value> --identity.type <value> --identity.first-name <value> --identity.last-name <value> --identity.contact-phone <value> --address <value> --address.street <value> --address.postal-code <value> --address.city <value> --documents <value>` - Submit the end user
- `roark phone-number end-user document-upload create --kind <value> --filename <value> --content-type <value> --byte-size <value>` - Upload an end-user document
- `roark phone-number end-user get --country <value>` - Get the end user on file
- `roark phone-number list` - List phone numbers
- `roark phone-number update <phone-number-id>` - Update a phone number
- `roark phone-number verification refresh <phone-number-id>` - Refresh a phone number's verification
- `roark project list` - List accessible projects
- `roark simulation audio-clip list` - List audio clips
- `roark simulation auto-optimization cancel <auto-optimization-id>` - Cancel an auto-optimization
- `roark simulation auto-optimization get <auto-optimization-id>` - Get an auto-optimization
- `roark simulation auto-optimization list` - List auto-optimizations
- `roark simulation auto-optimization start --data '{...}'` - Auto-optimize a simulation
- `roark simulation environment create --name <value> --background-noise <value>` - Create an environment
- `roark simulation environment delete <environment-id>` - Delete an environment
- `roark simulation environment get <environment-id>` - Get an environment
- `roark simulation environment list` - List environments
- `roark simulation environment update <environment-id>` - Update an environment
- `roark simulation group create --name <value> --simulation-run-plan-ids <value>` - Create a plan group
- `roark simulation group delete <group-id>` - Delete a plan group
- `roark simulation group get <group-id>` - Get a plan group
- `roark simulation group list` - List plan groups
- `roark simulation group run <group-id>` - Run a plan group
- `roark simulation group update <group-id>` - Update a plan group
- `roark simulation job get <job-id>` - Get a simulated call
- `roark simulation job lookup --roark-phone-number <value>` - Find a simulated call by phone number
- `roark simulation job tool-mock list <job-id>` - List mocked tool invocations
- `roark simulation persona create --name <value> --language <value> --accent <value> --gender <value>` - Create a persona
- `roark simulation persona get <persona-id>` - Get a persona
- `roark simulation persona list` - List personas
- `roark simulation persona update <persona-id>` - Update a persona
- `roark simulation phone-number list` - List simulation phone numbers
- `roark simulation plan create --data '{...}'` - Create a run plan
- `roark simulation plan delete <plan-id>` - Delete a run plan
- `roark simulation plan get <plan-id>` - Get a run plan
- `roark simulation plan job cancel <job-id>` - Cancel a simulation run
- `roark simulation plan job cost get <job-id>` - Get a simulation run's cost
- `roark simulation plan job debrief create <job-id>` - Generate a simulation run debrief
- `roark simulation plan job delete <job-id>` - Delete a simulation run
- `roark simulation plan job get <job-id>` - Get a simulation run
- `roark simulation plan job list` - List simulation runs
- `roark simulation plan job rescore <job-id>` - Re-score a simulation run
- `roark simulation plan job result get <job-id>` - Get a simulation run's results
- `roark simulation plan job start <plan-id>` - Run a simulation plan
- `roark simulation plan job-rescore get <job-id>` - Get a simulation run's latest re-score
- `roark simulation plan list` - List run plans
- `roark simulation plan update <plan-id>` - Update a run plan
- `roark simulation resource generate --agent-ids <value>` - Generate simulation resources
- `roark simulation resource-generation answer <generation-id> --text <value>` - Answer a simulation resource generation's question
- `roark simulation resource-generation cancel <generation-id>` - Cancel a running simulation resource generation
- `roark simulation resource-generation get <generation-id>` - Get a simulation resource generation
- `roark simulation resource-generation guidance send <generation-id> --text <value>` - Guide a running simulation resource generation
- `roark simulation resource-generation list` - List simulation resource generations
- `roark simulation run --data '{...}'` - Run a simulation
- `roark simulation run-group create` - Create a run group
- `roark simulation run-group delete <group-id>` - Delete a run group
- `roark simulation run-group get <group-id>` - Get a run group
- `roark simulation run-group list` - List run groups
- `roark simulation run-group report regenerate <group-id>` - Regenerate a run group report
- `roark simulation template list` - List simulation templates
- `roark simulation tool mock --simulation-job-id <value> --tool-name <value>` - Mock a tool call during a test call
- `roark simulation tool-fixture create --tool-name <value>` - Set a tool fixture
- `roark simulation tool-fixture delete <fixture-id>` - Delete a tool fixture
- `roark simulation tool-fixture list` - List tool fixtures
- `roark simulation tool-fixture update <fixture-id>` - Update a tool fixture
- `roark tool create --name <value> --description <value> --runtime.request <value> --calendar.calendar-connection-id <value> --calendar.operation <value> --calendar.appointment-types <value> --mcp.mcp-server-id <value> --mcp.tool <value> --transfer.destination <value>` - Create a tool
- `roark tool delete <tool-id>` - Delete a tool
- `roark tool get <tool-id>` - Get a tool
- `roark tool list` - List tools
- `roark tool update <tool-id> --name <value> --description <value> --runtime.request <value> --calendar.calendar-connection-id <value> --calendar.operation <value> --calendar.appointment-types <value> --mcp.mcp-server-id <value> --mcp.tool <value> --transfer.destination <value>` - Update a tool
- `roark usage get --from <value> --to <value>` - Get usage and cost
- `roark webhook create --url <value> --events <value>` - Create a webhook
- `roark webhook delete <webhook-id>` - Delete a webhook
- `roark webhook get <webhook-id>` - Get a webhook
- `roark webhook list` - List webhooks
- `roark whoami` - Get the current credential

## Optional flags

Run `roark <command> --help` for the full flag list of any command, including
types, allowed values and which are repeatable.
