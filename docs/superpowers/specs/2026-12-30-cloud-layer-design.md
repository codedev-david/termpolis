# Lumopolis cloud layer (read-only) — design

In 2.0 by David's decision of 2026-12-30; Azure **and AWS** by the decision of 2026-12-31. Google Cloud comes in a later 2.x
and uses the same parts. Settles section 5.11 of the world view design.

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
1. **The person's own signed-in `az` or `aws` (chosen; David agreed to `az` 2026-12-13).** No login of ours, no new account set-up, whatever
   read-only role they have. Cost: `az` must be installed, each command takes seconds, and see "Work computers".
2. Our own Microsoft sign-in: quicker calls, but Termpolis would hold a cloud login, and many companies must approve the app.
3. Reading `az`'s saved login and calling Azure ourselves: refused. We never read another program's login.

## Safety
- **One door per cloud.** `azCommands.ts` and `awsCommands.ts` build every command from a closed list. There is no function that
  takes a verb or an address. Each runner accepts only a value its own list made, and checks it again just before it runs.
  A test calls every builder and fails on any verb but those below, and another fails if any other file under `src/` names
  either program.
- **Turned on one cloud at a time.** Each has its own list on screen and its own Turn on. Turning one off stops it and forgets
  what it read.
- **No shell.** Subscription, group and app names go in as whole arguments, after a strict character check. On Windows `az` is a
  `.cmd` file, which needs a shell, so the Python program beside it is started directly; if it is not there, the layer says so.
- **Only the fields we show come back**: every command carries `--query`.
- **Limits**: 60 s a command, 3 at a time, 2 MB of output, 500 services, the last 24 hours. A refresh can be cancelled.
- **Nothing of it is saved.** Results live in memory until the app closes or the project is closed. Only "on", and the chosen
  subscription and resource groups, are kept, in the Lumopolis settings on this computer. Exports never carry any of it.
- **To the AI**: only when a question is asked, and only names, counts and times.

## The Azure commands
| # | Command | What for |
|---|---|---|
| 1 | `az account list` | The subscriptions to choose from (id, name) |
| 2 | `az group list` | The resource groups to choose from |
| 3 | `az resource list` | The services in the chosen group: name, kind, region |
| 4 | `az rest --method get …/Microsoft.ResourceHealth/availabilityStatuses` | Is each one up |
| 5 | `az rest --method get …/Microsoft.Web/sites` | Is each app running or stopped |
| 6 | `az rest --method get …/sites/<app>/deployments` | When it was last deployed |
| 7 | `az rest --method get …/Microsoft.Insights/components` | Which Application Insights belongs to it |
| 8 | `az rest --method get https://api.applicationinsights.io/v1/apps/<id>/query` | One fixed question: requests, the slowest operations by name, calls to other services and errors, as counts and times |

`--method get` is fixed text. Never: `az login`, `az account get-access-token`, anything about keys, app settings, connection
strings or publishing profiles.

## The AWS commands
Every one but the first two carries `--profile`, `--region`, `--output json`, `--no-cli-pager` and a `--query` that drops what
is not shown. AWS CLI version 2 is needed.

| # | Command | What for |
|---|---|---|
| 1 | `aws configure list-profiles` | The profiles to choose from (names only) |
| 2 | `aws configure get region` | The region that profile uses, to offer it first |
| 3 | `aws cloudformation list-stacks` | The stacks to choose from, and whether the last deploy of one failed |
| 4 | `aws resource-groups list-groups` | The resource groups to choose from |
| 5 | `aws cloudformation list-stack-resources` | The services in a chosen stack |
| 6 | `aws resource-groups list-group-resources` | The services in a chosen group |
| 7 | `aws ecs describe-services` | Running against wanted copies, last rollout |
| 8 | `aws rds describe-db-instances` | Is each database up |
| 9 | `aws ec2 describe-instance-status` | Is each virtual machine up |
| 10 | `aws cloudwatch describe-alarms --state-value ALARM` | What has an alarm going off |
| 11 | `aws cloudwatch get-metric-data` | Requests, failures and times of the last 24 hours |
| 12 | `aws xray get-service-graph` | Calls between services, as counts and times |

Never: `aws configure list`, `export-credentials`, `sso`, `sts`, anything about keys, `lambda list-functions` or
`get-function-configuration` (their answers hold environment variables), Logs Insights (it is started and polled, and costs).

- **Names.** The CLI loads an argument that starts `file://` or `http://`, so every name is checked: no colon, never a dash
  first. An address the cloud gave is cut down to the name in it before it is used.
- **Groups.** AWS has no single one everybody uses, so both are offered: CloudFormation stacks (CDK and SAM make them) and
  Resource Groups (made from a tag, so they serve Terraform too). Stacks inside a chosen stack are read with it, 20 in all.
- **Up or down.** ECS: none wanted is stopped, none running is down, fewer than wanted is degraded. RDS and EC2: their own
  status. An alarm going off on a service makes it degraded, except the alarms that only drive automatic scaling, which are
  "in alarm" on every quiet day. A Lambda function has no up or down of its own: it is up while its calls succeed.
- **Measured.** Lambda: its own metrics. ECS: those of its load balancer's target group; a service without one says its requests
  were not measured, never "none". The 95 % time is the highest of the day's buckets, so "95 % took X or less" stays true.
- **Calls** come from X-Ray, which sees a sample: they are called "traced" everywhere and are never added to request counts.
  Asked in four parts of six hours, the longest it answers at once (reported by users; its reference page names no limit).
- **Not available**: errors by kind, and times per route. The panel does not pretend otherwise.
- **Cost.** Amazon charges about one cent per 1,000 measurements read; a refresh reads at most about 180. The turn-on screen
  says so.

## Work computers
On Windows `az` keeps its sign-in protected by the system, so **any** `az` command, from any program, reads it. Endpoint
security may log that under Termpolis, as it would for `az` typed in one of its terminals. `aws` reads its own saved sign-in the
same way. The turn-on screen says so in plain words. On David's laptop none of these is run before David approves these tables.

## Matching services to the map
1. An app's name in Application Insights (`cloud_RoleName`) or X-Ray, or its name in the cloud, against each part's service names
   (`runtimeNames`: read from the code, editable on the card), ignoring case.
2. No match: it is listed under "Not matched to a part", with how to add its name on the right card. Never guessed.

A service that a matched part calls, or that is in the group, is drawn as an orb outside the map, at most 24, busiest first;
the rest are in the list. Lines to it come only from measured calls. It stands on a ring just outside the parts, beside the
part that calls it most, so its line is short; one that no part calls stands at the back. The sign on a line names both ends.

## What people see
- **Cloud** in the toolbar. Off: what it does, the table above, the work-computer note, **Turn on**. On: which cloud, the
  subscription or profile and region, the groups, **Refresh**, "as of 14:05", and the services worst first: down, failing, slow, then the rest.
- **On the map**: a slow part glows (the engine's existing heat), and a line's width follows its measured rate.
- **Signs on the 3D map** (2026-12-31): a red or amber sign, with words, over each failing or slow part, service and line (`marks.ts`, `setMarks`). At most
  24, worst first; they stand still, show far out, and open the card. Failing lines are red, slow ones amber. The 2D map has none in 2.0.
- **On a card**: "In the cloud": up or down, last deploy, requests a minute, time for the slowest 5 %, errors by kind.
- **Errors say what to do**: not installed, signed out (`az login` or `aws sso login`, which the person runs), no access, timed out.
- A question ("why is checkout slow?") carries the matched numbers with evidence of kind `metric` or `deploy`. At most eight parts or services go with it: the selected ones, then the matched ones, then what is down, failing or slow. Questions about what is slow or failing always go to the person's agent, because the small model on this computer answers from the map alone.

## Parts
| File | Job |
|---|---|
| `src/shared/world/cloud.ts` | `CloudSnapshot`, and `withCloud(doc, snapshot)`, pure: heat, rates, orbs |
| `src/main/world/cloud/cloudRun.ts` | Runs a listed command in the background host: limits, cancel, what went wrong |
| `src/main/world/cloud/azCommands.ts`, `awsCommands.ts` | The closed lists |
| `src/main/world/cloud/azRun.ts`, `awsRun.ts` | Find the program, and read its error words |
| `src/main/world/cloud/azRead.ts`, `awsRead.ts` | Its output to a `CloudSnapshot`; bad output is an error, never a crash |
| `src/main/world/cloud/cloudIpc.ts` | Turn on, choose, refresh, cancel |
| `src/renderer/src/components/World/CloudPanel.tsx` | The panel |

## Proof
Unit tests on recorded-shape output; a real-app test with stand-ins for `az` and `aws` (no live cloud in CI); the freeze and memory tests
with a refresh running. Then **one real run of each cloud by David on a read-only role before it ships**: until then, Azure
command 8 through `az rest` is unproven (Microsoft's current page shows the POST form; the GET form is from older pages), and so
are the AWS CLI's exact error words, `NextToken` inside a `--query`, and what X-Ray charges for the service graph.

## Calls I made
Error counts by kind, no message text, until David says otherwise. Free, like the rest of Lumopolis. One cloud, one
subscription (or profile and region) and up to five groups a project; reading another replaces it. A new place
is kept only once it was read: when that fails, the last picture and its place stay.
