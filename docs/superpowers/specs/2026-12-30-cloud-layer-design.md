# Lumopolis cloud layer (read-only) — design

In 2.0 by David's decision of 2026-12-30. Settles section 5.11 of the world view design. Azure first; AWS and Google Cloud
use the same parts afterwards.

## Why
The map shows what the code is. This shows how it is doing: which cloud services the app uses, whether they are up, when each
was last deployed, where the time goes and what is failing, on the same map.

## Goals
- The services that exist around an app, its health and last deploy, its slow and failing parts, and its error log in numbers.
- Nothing runs until the person turns it on, having seen every command it can run.
- A project with no cloud, or a person who never turns it on, sees no difference and starts no program.

## Not in 2.0
Changing anything in a cloud. Background polling. Log message text. Traces replayed as packets. Planned-against-deployed
comparison (the Bicep and Terraform reading knows names only, not enough to say "missing" and be right).

## Approaches
1. **The person's own signed-in `az` (chosen; David agreed 2026-12-13).** No login of ours, no new account set-up, whatever
   read-only role they have. Cost: `az` must be installed, each command takes seconds, and see "Work computers".
2. Our own Microsoft sign-in: quicker calls, but Termpolis would hold a cloud login, and many companies must approve the app.
3. Reading `az`'s saved login and calling Azure ourselves: refused. We never read another program's login.

## Safety
- **One door.** `src/main/world/cloud/azCommands.ts` builds every command from a closed list. There is no function that takes a
  verb or an address. `runAz` accepts only a value that module made, and checks it again against the list just before it runs.
  A test calls every builder and fails on any verb but those below, and another fails if any other file under `src/` names `az`.
- **No shell.** Subscription, group and app names go in as whole arguments, after a strict character check. On Windows `az` is a
  `.cmd` file, which needs a shell, so the Python program beside it is started directly; if it is not there, the layer says so.
- **Only the fields we show come back**: every command carries `--query`.
- **Limits**: 60 s a command, 3 at a time, 2 MB of output, 500 services, the last 24 hours. A refresh can be cancelled.
- **Nothing of it is saved.** Results live in memory until the app closes or the project is closed. Only "on", and the chosen
  subscription and resource groups, are kept, in the Lumopolis settings on this computer. Exports never carry any of it.
- **To the AI**: only when a question is asked, and only names, counts and times.

## The commands
| # | Command | What for |
|---|---|---|
| 1 | `az version` | Is it installed |
| 2 | `az account list` | The subscriptions to choose from (id, name) |
| 3 | `az group list` | The resource groups to choose from |
| 4 | `az resource list` | The services in the chosen group: name, kind, region |
| 5 | `az rest --method get …/Microsoft.ResourceHealth/availabilityStatuses` | Is each one up |
| 6 | `az rest --method get …/Microsoft.Web/sites` | Is each app running or stopped |
| 7 | `az rest --method get …/sites/<app>/deployments` | When it was last deployed |
| 8 | `az rest --method get …/Microsoft.Insights/components` | Which Application Insights belongs to it |
| 9 | `az rest --method get https://api.applicationinsights.io/v1/apps/<id>/query` | One fixed question: requests, the slowest operations by name, calls to other services and errors, as counts and times |

`--method get` is fixed text. Never: `az login`, `az account get-access-token`, anything about keys, app settings, connection
strings or publishing profiles.

## Work computers
On Windows `az` keeps its sign-in protected by the system, so **any** `az` command, from any program, reads it. Endpoint
security may log that under Termpolis, as it would for `az` typed in one of its terminals. The turn-on screen says so in plain
words. On David's laptop none of these is run before he approves this table.

## Matching services to the map
1. An app's name in Application Insights (`cloud_RoleName`), or its Azure name, against each part's service names
   (`runtimeNames`: read from the code, editable on the card), ignoring case.
2. No match: it is listed under "Not matched to a part", with how to add its name on the right card. Never guessed.

A service that a matched part calls, or that is in the group, is drawn as an orb outside the map, at most 24, busiest first;
the rest are in the list. Lines to it come only from measured calls.

## What people see
- **Cloud** in the toolbar. Off: what it does, the table above, the work-computer note, **Turn on**. On: subscription, resource
  groups, **Refresh**, "as of 14:05", and the services worst first: down, failing, slow, then the rest.
- **On the map**: a slow part glows (the engine's existing heat), and a line's width follows its measured rate.
- **On a card**: "In the cloud": up or down, last deploy, requests a minute, time for the slowest 5 %, errors by kind.
- **Errors say what to do**: not installed, signed out (`az login`, which the person runs), no access, timed out.
- A question ("why is checkout slow?") carries the matched numbers with evidence of kind `metric` or `deploy`. At most eight parts or services go with it: the selected ones, then the matched ones, then what is down, failing or slow. Questions about what is slow or failing always go to the person's agent, because the small model on this computer answers from the map alone.

## Parts
| File | Job |
|---|---|
| `src/shared/world/cloud.ts` | `CloudSnapshot`, and `withCloud(doc, snapshot)`, pure: heat, rates, orbs |
| `src/main/world/cloud/azCommands.ts` | The closed list |
| `src/main/world/cloud/azRun.ts` | Finds and runs `az` in the background host |
| `src/main/world/cloud/azRead.ts` | Its output to a `CloudSnapshot`; bad output is an error, never a crash |
| `src/main/world/cloud/cloudIpc.ts` | Turn on, choose, refresh, cancel |
| `src/renderer/src/components/World/CloudPanel.tsx` | The panel |

## Proof
Unit tests on recorded-shape output; a real-app test with a stand-in `az` (no live cloud in CI); the freeze and memory tests
with a refresh running. Then **one real run by David on a read-only role before it ships**: until then, command 9 through
`az rest` is unproven (Microsoft's current page shows the POST form; the GET form is from older pages).

## Calls I made
Error counts by kind, no message text, until David says otherwise. Free, like the rest of Lumopolis. One subscription and up to
five groups a project.
