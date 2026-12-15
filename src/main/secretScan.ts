// The secret scanner: the ~97 redaction rules and the pure-regex scan that applies them.
//
// It lives apart from aiSecurity.ts because aiSecurity imports 'electron' (a namespace import, for
// initAiSecurity), and the Lumopolis world host runs in a utilityProcess whose import graph may not
// touch a value from 'electron' at all (tests/electron/worldHostImports.test.ts). aiSecurity
// re-exports everything here, so the memory write path, the audit and the world host all run the
// ONE rule table. This module imports nothing.

export interface RedactionRule {
  id: string
  label: string
  /** How sure a match is to be a live credential, which decides what screenText does with it.
   *  `high`: a token whose own shape names it (a vendor prefix or format that does not occur by
   *  accident), removed wherever text crosses to another computer. The three private-key block
   *  rules are `high` too, but screenText does not run them (SCREEN_RULES).
   *  `heuristic`: a match that leans on a variable name, a nearby word, or a generic URL or
   *  assignment shape, or a value meant to sit in code (a publishable key, a client id, a DSN).
   *  Those are as often examples, fixtures and test data, and removing them corrupts the code a
   *  delegated job came back with, so they are only reported. */
  precision: 'high' | 'heuristic'
  /** A key-block rule's test for key material in its match: a long body line or its END line.
   *  Nothing reads it now. screenText, which did, leaves the three key-block rules out and finds a
   *  key by what its bytes decode to (SCREEN_RULES); it stays so this table and the git hook's copy
   *  (secretRules.cjs) stay the same. */
  keyMaterial?: RegExp
  pattern: RegExp
  /** Capture group holding the secret's NAME (e.g. `DB_PASSWORD`, `apiKey`). We log the name
   *  and never the value — that is what tells you what to rotate, without us storing it. */
  nameGroup?: number
}

// Patterns scoped to well-shaped, low-false-positive secrets. We deliberately
// avoid generic password regexes — those produce too many false hits and
// erode user trust. Real secret scanners on top of our pipeline (Gitleaks,
// truffleHog) can be added later, but for in-the-loop terminal use, the
// catch-rate of the rules below covers the highest-risk patterns.
// Exported ONLY so tests/electron/secretRulesSync.test.ts can prove that the standalone
// git-hook rule table (src/mcp-adapter/secretRules.cjs) has not drifted from this one.
// The hook scans in a plain node process with Termpolis possibly closed, so it cannot
// import this module — it carries its own copy, and that test is what keeps them identical.
//
// Text another computer controls is scanned too (Linked machines, screenText), on the main
// thread, so no rule may take more than linear time on a crafted input. Every run that a match
// can start in many places is bounded: the lookaheads (cloudflare_global and gh_runner_token look
// 200 characters ahead, contextual_secret 64 into its value), the name around a password or secret
// keyword (64 characters before it, 48 after), a URL scheme (32), the stretch between an Azure
// account's name and its key (1,024), and a private-key block (400 lines after its BEGIN line).
// An Azure connection string's account part ends at its first `AccountName=`: it once tried every
// one in a run, each to the run's end, 3.5 s on 265,536 characters of them.
// password_literal starts only where a name starts, and a JWT not right after a `-`: with either
// starting inside a run, `pwd.pwd.…` or `eyJ-eyJ-…` cost seconds per 20,000 characters.
// aiSecurityScreen.test.ts times every rule on such runs.
//
// An answer cut to its tail is screened with what came before the cut. The rules screenText runs
// look back as far as the longest match one makes in real text, a token of a few hundred characters
// (linkedJobs' SCREEN_LOOKBACK_CHARS): a rule that takes more needs that raised with it. A private
// key is found there by keyMaterial's detectors, which look back for its own opener instead.
export const RULES: RedactionRule[] = [
  // === AWS ===
  { id: 'aws_access_key', label: 'AWS Access Key ID', precision: 'high', pattern: /\b(?:AKIA|ASIA|AROA|AIDA|ANPA|ANVA|ASCA)[0-9A-Z]{16}\b/g },
  { id: 'aws_secret', label: 'AWS Secret-shaped 40-char base64', precision: 'heuristic', pattern: /\b(?:aws_secret|secret_access_key|aws_secret_access_key)\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})["']?/gi },
  { id: 'aws_session_token', label: 'AWS session token', precision: 'heuristic', pattern: /\b(?:aws_session_token|x-amz-security-token)\s*[:=]\s*["']?([A-Za-z0-9/+=]{100,})["']?/gi },
  // === GitHub ===
  { id: 'gh_pat', label: 'GitHub PAT (ghp/gho/ghu/ghs/ghr)', precision: 'high', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { id: 'gh_fine_grained', label: 'GitHub fine-grained token', precision: 'high', pattern: /\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  // === GitLab / Bitbucket ===
  { id: 'gitlab_pat', label: 'GitLab PAT', precision: 'high', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'gitlab_runner', label: 'GitLab Runner token', precision: 'high', pattern: /\bglrt-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'bitbucket_app_pw', label: 'Bitbucket app password', precision: 'high', pattern: /\bATBB[A-Za-z0-9]{32,}\b/g },
  // === AI providers ===
  { id: 'openai_key', label: 'OpenAI API key', precision: 'high', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { id: 'anthropic_key', label: 'Anthropic API key', precision: 'high', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'google_api', label: 'Google API key', precision: 'high', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'huggingface', label: 'HuggingFace token', precision: 'high', pattern: /\bhf_[A-Za-z0-9]{34}\b/g },
  { id: 'cohere_key', label: 'Cohere API key', precision: 'heuristic', pattern: /\b(?:COHERE_API_KEY|cohere_api_key)\s*[:=]\s*["']?([A-Za-z0-9]{40})["']?/g },
  { id: 'replicate_token', label: 'Replicate API token', precision: 'high', pattern: /\br8_[A-Za-z0-9]{40}\b/g },
  // === Azure ===
  { id: 'azure_storage_key', label: 'Azure Storage AccountKey', precision: 'heuristic', pattern: /AccountKey\s*=\s*([A-Za-z0-9+/=]{86,90})/g },
  { id: 'azure_sas', label: 'Azure SAS signature', precision: 'heuristic', pattern: /[?&]sig=([A-Za-z0-9%]{40,})/g },
  { id: 'azure_conn_string', label: 'Azure connection string', precision: 'heuristic', pattern: /DefaultEndpointsProtocol=https?;(?:(?!AccountName=)[^;\s])*AccountName=[^;\s]+;[^\s]{0,1024}AccountKey=[^;\s]+/g },
  { id: 'azure_devops_pat', label: 'Azure DevOps PAT', precision: 'heuristic', pattern: /\b(?:AZURE_DEVOPS_PAT|ADO_PAT|VSTS_PAT|SYSTEM_ACCESSTOKEN)\s*[:=]\s*["']?([a-z0-9]{52})["']?/gi },
  { id: 'azure_client_secret', label: 'Azure AD client secret (named)', precision: 'heuristic', pattern: /\b(?:AZURE_CLIENT_SECRET|ARM_CLIENT_SECRET|client[_-]?secret)\s*[:=]\s*["']?([A-Za-z0-9~_.-]{34,})["']?/gi },
  // === GCP ===
  { id: 'gcp_sa_json', label: 'GCP service-account JSON', precision: 'heuristic', pattern: /"type"\s*:\s*"service_account"/g },
  { id: 'gcp_oauth_client', label: 'GCP OAuth client ID', precision: 'heuristic', pattern: /\b[0-9]{12}-[a-z0-9]{32}\.apps\.googleusercontent\.com\b/g },
  // === Slack / chat ===
  { id: 'slack_token', label: 'Slack token', precision: 'high', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'slack_webhook', label: 'Slack incoming webhook', precision: 'high', pattern: /\bhttps:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{20,}\b/g },
  { id: 'discord_bot', label: 'Discord bot token', precision: 'heuristic', pattern: /\b[MN][A-Za-z\d]{23}\.[\w-]{6}\.[\w-]{27,}\b/g },
  { id: 'discord_webhook', label: 'Discord webhook', precision: 'high', pattern: /\bhttps:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{40,}\b/g },
  { id: 'telegram_bot', label: 'Telegram bot token', precision: 'heuristic', pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
  // === Payments ===
  { id: 'stripe_secret', label: 'Stripe secret key', precision: 'high', pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { id: 'stripe_pub', label: 'Stripe publishable key (info)', precision: 'heuristic', pattern: /\bpk_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { id: 'paypal_braintree', label: 'PayPal Braintree access token', precision: 'high', pattern: /\baccess_token\$production\$[a-z0-9]{16}\$[a-f0-9]{32}\b/g },
  { id: 'square_oauth', label: 'Square OAuth secret', precision: 'high', pattern: /\bsq0(?:csp|atp|idp)-[A-Za-z0-9_-]{22,}\b/g },
  // === Comms / email ===
  { id: 'twilio_sid', label: 'Twilio Account SID', precision: 'heuristic', pattern: /\bAC[a-f0-9]{32}\b/g },
  { id: 'twilio_token', label: 'Twilio auth token (named)', precision: 'heuristic', pattern: /\b(?:TWILIO_AUTH_TOKEN|twilio_auth_token)\s*[:=]\s*["']?([a-f0-9]{32})["']?/gi },
  { id: 'sendgrid_key', label: 'SendGrid API key', precision: 'high', pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { id: 'mailgun_key', label: 'Mailgun API key', precision: 'heuristic', pattern: /\bkey-[a-f0-9]{32}\b/g },
  { id: 'mailchimp_key', label: 'Mailchimp API key', precision: 'high', pattern: /\b[a-f0-9]{32}-us\d{1,2}\b/g },
  { id: 'postmark_token', label: 'Postmark server token', precision: 'heuristic', pattern: /\b(?:POSTMARK_(?:SERVER|API)_TOKEN|postmark_token)\s*[:=]\s*["']?([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})["']?/gi },
  // === Cloud / infra ===
  { id: 'cloudflare_api', label: 'Cloudflare API token', precision: 'heuristic', pattern: /\b(?:CF_API_TOKEN|CLOUDFLARE_API_TOKEN)\s*[:=]\s*["']?([A-Za-z0-9_-]{40})["']?/gi },
  { id: 'cloudflare_global', label: 'Cloudflare Global API key', precision: 'heuristic', pattern: /\b[a-f0-9]{37}\b(?=.{0,200}cloudflare)/gi },
  { id: 'digitalocean_pat', label: 'DigitalOcean PAT', precision: 'high', pattern: /\bdo[opt]_v1_[a-f0-9]{64}\b/g },
  { id: 'heroku_api', label: 'Heroku API key (named)', precision: 'heuristic', pattern: /\b(?:HEROKU_API_KEY|heroku_api_key)\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?/gi },
  { id: 'netlify_token', label: 'Netlify token (named)', precision: 'heuristic', pattern: /\b(?:NETLIFY_AUTH_TOKEN|netlify_auth_token)\s*[:=]\s*["']?([A-Za-z0-9_-]{40,})["']?/gi },
  { id: 'vercel_token', label: 'Vercel token (named)', precision: 'heuristic', pattern: /\b(?:VERCEL_TOKEN|vercel_token)\s*[:=]\s*["']?([A-Za-z0-9]{24})["']?/gi },
  { id: 'fly_api', label: 'Fly.io API token', precision: 'high', pattern: /\bfo1_[A-Za-z0-9_-]{20,}\b/g },
  { id: 'render_api', label: 'Render API key', precision: 'high', pattern: /\brnd_[A-Za-z0-9]{30,}\b/g },
  { id: 'pulumi_pat', label: 'Pulumi PAT', precision: 'high', pattern: /\bpul-[a-f0-9]{40}\b/g },
  // === Project mgmt / dev tools ===
  { id: 'linear_api', label: 'Linear API key', precision: 'high', pattern: /\blin_(?:api|oauth)_[A-Za-z0-9]{40,}\b/g },
  { id: 'notion_secret', label: 'Notion integration secret', precision: 'high', pattern: /\bsecret_[A-Za-z0-9]{43}\b/g },
  { id: 'asana_pat', label: 'Asana PAT', precision: 'high', pattern: /\b\d+\/[a-f0-9]{32}:[a-f0-9]{32}\b/g },
  { id: 'jira_token', label: 'Jira/Atlassian API token', precision: 'heuristic', pattern: /\b(?:JIRA_API_TOKEN|ATLASSIAN_API_TOKEN|jira_api_token)\s*[:=]\s*["']?([A-Za-z0-9]{24,})["']?/gi },
  { id: 'figma_pat', label: 'Figma PAT', precision: 'high', pattern: /\bfigd_[A-Za-z0-9_-]{30,}\b/g },
  // === Package registries ===
  { id: 'npm_token', label: 'npm access token', precision: 'high', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'npm_authtoken_line', label: 'npm _authToken line', precision: 'heuristic', pattern: /\/\/registry\.npmjs\.org\/:_authToken=[A-Za-z0-9_-]+/g },
  { id: 'pypi_token', label: 'PyPI upload token', precision: 'high', pattern: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]+/g },
  { id: 'docker_pat', label: 'Docker Hub PAT', precision: 'high', pattern: /\bdckr_pat_[A-Za-z0-9_-]{27,}\b/g },
  // === Monitoring / analytics ===
  { id: 'sentry_dsn', label: 'Sentry DSN', precision: 'heuristic', pattern: /\bhttps:\/\/[a-f0-9]{32}@[a-z0-9.-]+\/\d+\b/g },
  { id: 'datadog_api', label: 'Datadog API key (named)', precision: 'heuristic', pattern: /\b(?:DD_API_KEY|DATADOG_API_KEY|datadog_api_key)\s*[:=]\s*["']?([a-f0-9]{32})["']?/gi },
  { id: 'datadog_app', label: 'Datadog APP key (named)', precision: 'heuristic', pattern: /\b(?:DD_APP_KEY|DATADOG_APP_KEY|datadog_app_key)\s*[:=]\s*["']?([a-f0-9]{40})["']?/gi },
  { id: 'pagerduty', label: 'PagerDuty token (named)', precision: 'heuristic', pattern: /\b(?:PAGERDUTY_(?:API_)?TOKEN|pagerduty_token)\s*[:=]\s*["']?([A-Za-z0-9_-]{20,})["']?/gi },
  { id: 'algolia_admin', label: 'Algolia admin key (named)', precision: 'heuristic', pattern: /\b(?:ALGOLIA_(?:ADMIN_)?API_KEY|algolia_admin_api_key)\s*[:=]\s*["']?([a-f0-9]{32})["']?/gi },
  { id: 'mapbox_secret', label: 'Mapbox secret token', precision: 'high', pattern: /\bsk\.eyJ[A-Za-z0-9_-]{50,}\b/g },
  { id: 'okta_token', label: 'Okta API token (named)', precision: 'heuristic', pattern: /\b(?:OKTA_API_TOKEN|okta_api_token)\s*[:=]\s*["']?(00[A-Za-z0-9_-]{40})["']?/gi },
  { id: 'auth0_secret', label: 'Auth0 client secret (named)', precision: 'heuristic', pattern: /\b(?:AUTH0_CLIENT_SECRET|auth0_client_secret)\s*[:=]\s*["']?([A-Za-z0-9_-]{40,})["']?/gi },
  // === Database connection strings ===
  { id: 'postgres_url', label: 'Postgres URL with credentials', precision: 'heuristic', pattern: /\bpostgres(?:ql)?:\/\/[^:\s/]+:[^@\s/]+@[^/\s]+\/[^\s]+/g },
  { id: 'mysql_url', label: 'MySQL URL with credentials', precision: 'heuristic', pattern: /\bmysql:\/\/[^:\s/]+:[^@\s/]+@[^/\s]+\/[^\s]+/g },
  { id: 'mongodb_url', label: 'MongoDB URL with credentials', precision: 'heuristic', pattern: /\bmongodb(?:\+srv)?:\/\/[^:\s/]+:[^@\s/]+@[^/\s]+/g },
  { id: 'redis_url', label: 'Redis URL with credentials', precision: 'heuristic', pattern: /\bredis(?:s)?:\/\/[^:\s/]*:[^@\s/]+@[^/\s]+/g },
  { id: 'http_basic_auth', label: 'HTTP basic-auth URL', precision: 'heuristic', pattern: /\bhttps?:\/\/[^:\s/]+:[^@\s/]{6,}@[^\s]+/g },
  // === Secrets vaults / 1P / KMS ===
  { id: 'vault_token', label: 'HashiCorp Vault token', precision: 'high', pattern: /\bhvs\.[A-Za-z0-9_-]{20,}\b/g },
  { id: 'vault_legacy', label: 'HashiCorp Vault legacy token (named)', precision: 'heuristic', pattern: /\b(?:VAULT_TOKEN|vault_token)\s*[:=]\s*["']?(s\.[A-Za-z0-9]{24,})["']?/gi },
  { id: 'tfcloud_token', label: 'Terraform Cloud token (named)', precision: 'heuristic', pattern: /\b(?:TFE_TOKEN|TF_CLOUD_TOKEN|TFC_TOKEN)\s*[:=]\s*["']?([A-Za-z0-9]+\.atlasv1\.[A-Za-z0-9]+)["']?/gi },
  { id: 'doppler_token', label: 'Doppler personal token', precision: 'high', pattern: /\bdp\.pt\.[A-Za-z0-9]{40,}\b/g },
  { id: 'doppler_service', label: 'Doppler service token', precision: 'high', pattern: /\bdp\.st\.[A-Za-z0-9]{40,}\b/g },
  { id: 'onepassword_secret', label: '1Password Connect secret', precision: 'heuristic', pattern: /\bops_[A-Za-z0-9_-]{30,}\b/g },
  // === GitHub additional ===
  { id: 'gh_oauth_secret', label: 'GitHub OAuth client secret (named)', precision: 'heuristic', pattern: /\b(?:GH_CLIENT_SECRET|GITHUB_CLIENT_SECRET)\s*[:=]\s*["']?([a-f0-9]{40})["']?/gi },
  { id: 'gh_app_jwt_named', label: 'GitHub App private key (named)', precision: 'heuristic', pattern: /\b(?:GITHUB_APP_PRIVATE_KEY|GH_APP_PRIVATE_KEY)\s*[:=]/gi },
  { id: 'gh_runner_token', label: 'GitHub Actions runner token', precision: 'heuristic', pattern: /\bA[A-Z2-7]{31}\b(?=.{0,200}runner)/gi },
  // === CI/CD ===
  { id: 'circleci_pat', label: 'CircleCI PAT', precision: 'high', pattern: /\bCCIPAT_[A-Za-z0-9_-]{30,}\b/g },
  { id: 'circleci_legacy', label: 'CircleCI legacy token (named)', precision: 'heuristic', pattern: /\b(?:CIRCLECI_API_TOKEN|circle_token)\s*[:=]\s*["']?([a-f0-9]{40})["']?/gi },
  { id: 'travis_token', label: 'Travis CI token (named)', precision: 'heuristic', pattern: /\b(?:TRAVIS_(?:API_)?TOKEN|travis_token)\s*[:=]\s*["']?([A-Za-z0-9_-]{20,})["']?/gi },
  { id: 'codecov_token', label: 'Codecov upload token', precision: 'heuristic', pattern: /\b(?:CODECOV_TOKEN|codecov_token)\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?/gi },
  // === Observability ===
  { id: 'newrelic_license', label: 'New Relic license key (named)', precision: 'heuristic', pattern: /\b(?:NEW_RELIC_LICENSE_KEY|NR_LICENSE_KEY)\s*[:=]\s*["']?([A-Fa-f0-9]{40}|[A-Za-z0-9]{40}NRAL)["']?/gi },
  { id: 'rollbar_token', label: 'Rollbar access token (named)', precision: 'heuristic', pattern: /\b(?:ROLLBAR_(?:ACCESS_)?TOKEN|rollbar_token)\s*[:=]\s*["']?([a-f0-9]{32})["']?/gi },
  { id: 'honeycomb_key', label: 'Honeycomb API key (named)', precision: 'heuristic', pattern: /\b(?:HONEYCOMB_API_KEY|honeycomb_api_key)\s*[:=]\s*["']?([A-Za-z0-9]{32})["']?/gi },
  { id: 'lightstep_token', label: 'Lightstep access token (named)', precision: 'heuristic', pattern: /\b(?:LIGHTSTEP_ACCESS_TOKEN|lightstep_token)\s*[:=]\s*["']?([A-Za-z0-9]{40,})["']?/gi },
  // === SSH / GPG ===
  { id: 'ssh_dsa_pubkey', label: 'SSH DSA private key block', precision: 'high', keyMaterial: /-----END |[A-Za-z0-9+/=]{40}/, pattern: /-----BEGIN DSA PRIVATE KEY-----(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)(?:[A-Za-z0-9+/=]*|[A-Za-z][A-Za-z-]*: [^\r\n\\]*)(?=\r?\n|\\(?:r\\)?n|["']|$)){0,400}(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)-----END DSA PRIVATE KEY-----)?/g },
  { id: 'gpg_block', label: 'GPG/PGP private key block', precision: 'high', keyMaterial: /-----END |[A-Za-z0-9+/=]{40}/, pattern: /-----BEGIN PGP PRIVATE KEY BLOCK-----(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)(?:[A-Za-z0-9+/=]*|[A-Za-z][A-Za-z-]*: [^\r\n\\]*)(?=\r?\n|\\(?:r\\)?n|["']|$)){0,400}(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)-----END PGP PRIVATE KEY BLOCK-----)?/g },
  // === Auth tokens that show up in headers ===
  { id: 'bearer_token_named', label: 'Bearer token in named env (named)', precision: 'heuristic', pattern: /\b(?:AUTH_BEARER|AUTHORIZATION|BEARER_TOKEN)\s*[:=]\s*["']?(?:Bearer\s+)?([A-Za-z0-9._-]{40,})["']?/gi },
  // === Crypto / financial ===
  { id: 'coinbase_pat', label: 'Coinbase API key (named)', precision: 'heuristic', pattern: /\b(?:COINBASE_API_KEY|coinbase_api_key)\s*[:=]\s*["']?([A-Za-z0-9]{32})["']?/gi },
  // === Generic high-confidence shapes ===
  { id: 'jwt', label: 'JWT (3-part base64url)', precision: 'heuristic', pattern: /\b(?<!-)eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { id: 'private_key', label: 'PEM private key block', precision: 'high', keyMaterial: /-----END |[A-Za-z0-9+/=]{40}/, pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)(?:[A-Za-z0-9+/=]*|[A-Za-z][A-Za-z-]*: [^\r\n\\]*)(?=\r?\n|\\(?:r\\)?n|["']|$)){0,400}(?:(?:\r?\n[ \t]*|\\(?:r\\)?n)-----END (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----)?/g },
  // === .env-style — last because it's the loosest catch-all. ===
  // === Named secrets — the ones you can actually ACT on =================================
  //
  // These capture the secret's NAME (group 1), so the audit can say "DB_PASSWORD was sent to
  // Claude, 3 times" — which tells you exactly what to rotate. The VALUE is never captured.
  //
  // These are deliberately broader than the token rules above. The old code refused generic
  // password patterns because "too many false hits erode user trust" — but that was written
  // when a hit REWROTE YOUR PROMPT. A false positive was destructive. Now that we only ever
  // watch and log, a false positive costs one line in a log nobody is forced to read, while a
  // miss costs a leaked credential. The trade flipped, so the rules can.
  { id: 'env_secret', label: '.env-style SECRET/TOKEN/KEY assignment', precision: 'heuristic', nameGroup: 1, pattern: /\b([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|KEY|PASSWORD|PASSWD|API[_-]?KEY|CREDENTIAL|CREDENTIALS))\s*=\s*["']?[^\s"'#]{8,}["']?/g },
  { id: 'json_secret', label: 'Secret in a JSON config value (appsettings.json etc.)', precision: 'heuristic', nameGroup: 1, pattern: /"([A-Za-z0-9_.-]{0,64}?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|credential|access[_-]?key|private[_-]?key|connection[_-]?string)[A-Za-z0-9_.-]{0,48})"\s*:\s*"([^"\\]{6,})"/gi },
  { id: 'password_literal', label: 'Password assigned to a literal', precision: 'heuristic', nameGroup: 1, pattern: /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{0,64}?(?:password|passwd|pwd)[A-Za-z0-9_.-]{0,48})\s*[:=]\s*["']([^"'\s]{6,})["']/gi },
  { id: 'yaml_secret', label: 'Secret in a YAML/INI value', precision: 'heuristic', nameGroup: 1, pattern: /^[ \t]*([A-Za-z0-9_.-]{0,64}?(?:password|passwd|secret|token|api[_-]?key|apikey)[A-Za-z0-9_.-]{0,48})[ \t]*:[ \t]*["']?([^\s#"']{6,})["']?[ \t]*$/gim },
  { id: 'conn_string_password', label: 'Password in a connection string', precision: 'heuristic', nameGroup: 1, pattern: /\b(Password|Pwd)\s*=\s*([^;\s"']{4,})/gi },
  { id: 'basic_auth_url', label: 'Credentials embedded in a URL', precision: 'heuristic', nameGroup: 1, pattern: /\b[a-z][a-z0-9+.-]{0,31}:\/\/([^\s/:@]{1,64}):([^\s/:@]{3,})@/gi },
  // The shapeless secret. Every rule above matches either a KNOWN TOKEN SHAPE (AKIA…, ghp_…,
  // sk-ant-…) or a NAMED assignment. Neither fires on the most human thing in the world:
  //
  //     "here is the api key for this code, please add it to line 42: 8f3a9b2c4d5e6f7a…"
  //
  // A bare hex blob, an internal corporate token, a plain password — no prefix, no `=`, no
  // shape. Entropy alone can't save us (it flags hashes, UUIDs, git SHAs, base64 images).
  // But the giveaway isn't the blob — it's the WORDS AROUND IT. So: anchor on the word, and
  // require the nearby value to actually look like a credential (>=12 chars AND containing
  // both a digit and a letter), which is what keeps "rotate the api key in production" from
  // matching on "production". Heuristic, and named as one — but in watch-only mode a false
  // positive is one line in a log, while a miss is a leaked credential.
  { id: 'contextual_secret', label: 'Credential-shaped value next to the word key/token/password (heuristic)', precision: 'heuristic', nameGroup: 1, pattern: /\b(api[\s_-]?keys?|secrets?|tokens?|passwords?|passwd|credentials?|access[\s_-]?keys?|private[\s_-]?keys?)\b[^\n]{0,40}?[\s:="'`]\s*["'`]?((?=[A-Za-z0-9_+/=.-]{0,63}\d)(?=[A-Za-z0-9_+/=.-]{0,63}[A-Za-z])[A-Za-z0-9_+/=.-]{12,})["'`]?/gi },
]

export interface ScanResult {
  hitCount: number
  /** `name` is the IDENTIFIER that leaked (`DB_PASSWORD`, `apiKey`) — never the value.
   *  `sample` is a redacted fragment (`AKIA…Q2`) purely so a human can recognise which one. */
  hits: { rule: string; label: string; sample: string; name?: string }[]
  redacted: string
}


/** Where the group opened at `open` in a pattern's source closes. */
function groupEnd(src: string, open: number): number {
  let depth = 0
  let inClass = false
  let i = open
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') i++
    else if (inClass) inClass = c !== ']'
    else if (c === '[') inClass = true
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) break
  }
  return i
}

/** A piece of text every match of `pattern` contains, lower-cased for a rule that ignores case, or
 *  null when none can be read off the pattern safely. It is the run of literal characters at the
 *  start of the pattern (after any leading \b and lookbehinds, which take no text), up to the first
 *  piece of regex syntax; a quantifier right after the run may drop its last character, so that
 *  goes. A pattern with an alternative outside every group has none: the run would belong to its
 *  first branch. */
export function requiredLiteral(pattern: RegExp): string | null {
  const src = pattern.source
  let depth = 0
  let inClass = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') i++
    else if (inClass) inClass = c !== ']'
    else if (c === '[') inClass = true
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === '|' && depth === 0) return null
  }
  let run = ''
  let i = 0
  for (;;) {
    if (src.startsWith('\\b', i)) i += 2
    else if (src.startsWith('(?<!', i) || src.startsWith('(?<=', i)) i = groupEnd(src, i) + 1
    else break
  }
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') {
      // An escaped letter or digit is a class or an anchor (\d, \s, \b, \1), not a character. A
      // source never ends in a lone backslash, so there is always a next one.
      const next = src[i + 1]
      if (!/^[!-/:-@[-`{-~]$/.test(next)) break
      run += next
      i++
    } else if ('[](){}*+?|^$.'.includes(c) || !/^[ -~]$/.test(c)) {
      break
    } else {
      run += c
    }
  }
  if ('*+?{'.includes(src[i] ?? '_')) run = run.slice(0, -1)
  if (!run) return null
  return pattern.flags.includes('i') ? run.toLowerCase() : run
}

/** Each rule's literal, worked out once. */
export const LITERALS = new Map<RedactionRule, string | null>(RULES.map((rule) => [rule, requiredLiteral(rule.pattern)]))

/** Every match of every rule in `rules` (RULES unless told), rule by rule in table order, that starts
 *  at `start` or after (every rule is global, so its search starts there). The text before `start` is still the text's: a \b, a
 *  lookbehind or a line start there sees it, as in the whole text. A rule whose literal
 *  (requiredLiteral) is missing from the text it searches is not run: it cannot match. Most text
 *  carries none of the vendor prefixes, so most of the table is skipped by a substring search. */
export function forEachMatch(
  input: string,
  visit: (rule: RedactionRule, m: RegExpExecArray) => void,
  start = 0,
  rules: readonly RedactionRule[] = RULES,
): void {
  // A literal is where its match starts, so one that starts at `start` or after has it in here.
  const searched = start > 0 ? input.slice(start) : input
  let lower: string | undefined
  for (const rule of rules) {
    const literal = LITERALS.get(rule)
    if (literal) {
      // Every literal is printable ASCII, which a case-insensitive pattern matches only as its
      // ASCII self or its other case: lower-casing the text loses no match.
      const hay = rule.pattern.flags.includes('i') ? (lower ??= searched.toLowerCase()) : searched
      if (!hay.includes(literal)) continue
    }
    const re = new RegExp(rule.pattern.source, rule.pattern.flags)
    re.lastIndex = start
    let m: RegExpExecArray | null
    while ((m = re.exec(input)) !== null) {
      visit(rule, m)
      if (re.flags.indexOf('g') === -1) break
    }
  }
}

/** `input` redacted as scanText redacts it, except that a match spanning lines (a PEM block) keeps
 *  its line breaks after its marker, so line N of the result is line N of the input. For a caller
 *  that redacts a whole file and then takes a window of lines from it: redacting the window alone
 *  would miss a key whose first line (BEGIN) is above it. */
export function redactKeepingLines(input: string): string {
  if (typeof input !== 'string' || !input) return input ?? ''
  let redacted = input
  forEachMatch(input, (rule, m) => {
    const breaks = m[0].split('\n').length - 1
    redacted = redacted.split(m[0]).join('[REDACTED:' + rule.id + ']' + '\n'.repeat(breaks))
  })
  return redacted
}

export function scanText(input: string): ScanResult {
  if (typeof input !== 'string' || !input) {
    return { hitCount: 0, hits: [], redacted: input ?? '' }
  }
  let redacted = input
  const hits: ScanResult['hits'] = []
  forEachMatch(input, (rule, m) => {
    const matched = m[0]
    const sample = matched.length <= 8 ? '****' : matched.slice(0, 4) + '…' + matched.slice(-2)
    // The NAME (DB_PASSWORD, apiKey) is what makes the audit actionable — it tells you what
    // to rotate. The VALUE is never captured, never logged, never stored.
    const name = rule.nameGroup && m[rule.nameGroup] ? String(m[rule.nameGroup]) : undefined
    hits.push({ rule: rule.id, label: rule.label, sample, name })
    redacted = redacted.split(matched).join('[REDACTED:' + rule.id + ']')
  })
  return { hitCount: hits.length, hits, redacted }
}
