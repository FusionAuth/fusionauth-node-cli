## FusionAuth CLI

The FusionAuth CLI is a command line tool for interacting with FusionAuth. It is written in Typescript and is available as an NPM package.

## Requirements

* A supported LTS version of Node.js — 22.22.0 or newer (tested in CI on 22, 24 and 26)
* A FusionAuth instance (download it here: https://fusionauth.io/download)

## Installation & usage

To install and use @fusionauth/cli, run the following commands:
```bash
npm i @fusionauth/cli;
npx fusionauth --help;
```

You can install it globally for ease of use from anywhere, but global installations can potentially lead to conflicts and are not recommended:
```bash
npm i -g @fusionauth/cli;
fusionauth --help;
```

Currently, the CLI supports the following commands:
- Application management
  - `fusionauth application:create --name <name> --profile <spa|native|webapp> --redirect-uri <uri...> [--authorized-origin-url <url...>]` - Create an application in one of a few pre-defined, standard security profiles (spa, native, or webapp), automatically configuring the associated OAuth/JWT settings (and CORS headers, for spa — native apps don't go through a browser's CORS enforcement, so this is skipped for native). `--authorized-origin-url` is required if the app will make cross-origin requests from the browser, since enabling CORS alone doesn't allow any origin through — the origin still needs to be added to the system's CORS allowlist.
  - `fusionauth application:create [--name <name>] --data <json|@file.json>` - Create an application from a full custom JSON configuration, for cases the standard profiles don't cover. The JSON's own `name` field is used unless `--name` is explicitly passed, in which case it overrides the JSON.
  - `fusionauth application:update <application-id>` - Updates an application with provided data
    - `--host` - Required. Provide a FusionAuth host URL or add it via an environment variable (`FUSIONAUTH_HOST`)
    - `--key` - Required. Provide an API key with permissions for updating the given application or add via an environment variable( `FUSIONAUTH_API_KEY`)
    - `-d, --data <path-to-json-file>` - Provide a data file containing all the properties you wish to update constructed like the body of an application update
    - `-p, --prop <property.to.change=value>` - Update a single property in the application
  - `fusionauth application:get <application-id>` - Get a JSON representation of an application's settings
    - `--host` - Required. Provide a FusionAuth host URL or add it via an environment variable (`FUSIONAUTH_HOST`)
    - `--key` - Required. Provide an API key with permissions for updating the given application or add via an environment variable( `FUSIONAUTH_API_KEY`)
    - `-o, --output` - Optional. Writes the JSON object to the indicated file
- Common config check
  - `fusionauth check:common-config` - Checks to make sure common configuration settings are set.
- OAuth 2.1 compliance check
  - `fusionauth check:oauth-2-1` - Checks FusionAuth configuration for OAuth 2.1 compliance.
- Signing key CNSA (post-quantum) compliance check
  - `fusionauth check:signing-keys` - Checks all FusionAuth signing keys against NSA CNSA 1.0/2.0 post-quantum guidance.
- Signing key rotation
  - `fusionauth signing-key:rotate --target <tenant|application> --id <id> --old-key-id <keyId> [--new-key-id <keyId>]` - Rotates the access and/or id token signing key for a tenant or application, generating a new key (or reusing `--new-key-id`) and keeping the old key as a verification key so existing tokens stay valid until they expire.
  - `fusionauth signing-key:prune [--yes] [--json]` - Finds and deletes signing keys that aren't referenced by any tenant, application, identity provider, webhook, or entity type (e.g. old keys left over after rotation).
- Applications (beta)
  - `fusionauth application:create --name <name> --profile <spa|native|webapp> --redirect-uri <uri...> [--authorized-origin-url <url...>]` - Create an application in one of a few pre-defined, standard security profiles (spa, native, or webapp), automatically configuring the associated OAuth/JWT settings (and CORS headers, for spa — native apps don't go through a browser's CORS enforcement, so this is skipped for native). `--authorized-origin-url` is required if the app will make cross-origin requests from the browser, since enabling CORS alone doesn't allow any origin through — the origin still needs to be added to the system's CORS allowlist.
  - `fusionauth application:create [--name <name>] --data <json|@file.json>` - Create an application from a full custom JSON configuration, for cases the standard profiles don't cover. The JSON's own `name` field is used unless `--name` is explicitly passed, in which case it overrides the JSON.
- Emails
  - `fusionauth email:download` - Download a specific template or all email templates from a FusionAuth server.
  - `fusionauth email:duplicate` - Duplicate an email template locally.
  - `fusionauth email:html-to-text` - Convert HTML email templates to text, where the text template is missing.
  - `fusionauth email:upload` - Upload a specific template or all email templates to a FusionAuth server.
  - `fusionauth email:watch` - Watch the email template directory and upload changes to a FusionAuth server.
  - `fusionauth email:create` - Create a new email template locally.
Fake user generation
  - `fusionauth import:generate` - Generate JSON for importing fake users for testing.
- Kickstart (beta test)
  - `fusionauth kickstart:install [dir]` - Generate the appropriate files to kickstart and install FusionAuth
  - `fusionauth kickstart:start` - Run in the directory of a FusionAuth Docker image to run the image
  - `fusionauth kickstart:stop` - Run in the directory of a FusionAuth Docker image to stop the image
  - `fusionauth kickstart:kill` - Run in the directory of a FusionAuth Docker image to shutdown and wipe the FusionAuth instance
- Apply Configuration
  - `fusionauth apply --file <path>` - Apply a kickstart configuration file to a FusionAuth instance. Supports additional variable substitution with the following patterns:
    - `#{DEFAULT_TENANT_ID()}` - Fetch the default tenant ID from the FusionAuth instance
    - `#{ENV.VARIABLE_NAME}` - Access environment variables
    - `#{PROMPT('message')}` - Prompt user for input (displays value in console)
    - `#{PROMPT_HIDDEN('message')}` - Prompt user for input (hides value, suitable for passwords)
- Lambdas
  - `fusionauth lambda:update` - Update a lambda on a FusionAuth server.
  - `fusionauth lambda:delete` - Delete a lambda from a FusionAuth server.
  - `fusionauth lambda:retrieve` - Download a lambda from a FusionAuth server.
- Messages
  - `fusionauth message:download` - Download a specific message template or all message templates from a FusionAuth server.
  - `fusionauth message:upload` - Upload a specific message template or all message templates to a FusionAuth server.
- Themes
  - `fusionauth theme:download` - Download a theme from a FusionAuth server.
  - `fusionauth theme:upload` - Upload a theme to a FusionAuth server.
  - `fusionauth theme:watch` - Watch a theme directory and upload changes to a FusionAuth server.
- Telemetry
  - `fusionauth telemetry:enable` - Enables telemetry collection
  - `fusionauth telemetry:disable` - Disables telemetry collection

Instead of supplying the API key with the `-k` option on every command, you can set the `FUSIONAUTH_API_KEY` environment variable.
The same goes for the host URL option `-h`, which can be set with the `FUSIONAUTH_HOST` environment variable.

The `download` and `retrieve` commands will succeed even if there are no templates or lambdas to retrieve.

## Telemetry and data collection

By default, the FusionAuth CLI collects data about your usage. We use this to judge effectiveness of the CLI, check performance and reliability, and help drive new features and improvements. An anonymized unique ID is generated, and function usage information is stored by PostHog.

The CLI never transmits your payloads or command parameters.

If you'd prefer not to send usage data, run the following command:

```sh
npx fusionauth telemetry:disable
```

If you change your mind and decide to share usage data with us, run this command:

```sh
npx fusionauth telemetry:enable
```

## Questions and support

If you have a question or support issue regarding this client library, we'd love to hear from you.

If you have a paid edition with support included, please [open a ticket in your account portal](https://account.fusionauth.io/account/support/). Learn more about [paid editions here](https://fusionauth.io/pricing).

Otherwise, please [post your question in the community forum](https://fusionauth.io/community/forum/).

## Releasing

1. Run the release script from the main branch:

```bash
./scripts/release.sh patch  # or minor, major
```

2. Create a Pull Request from the release branch to `main`.

3. After the PR is merged, tag the release, make sure they match:

```bash
./scripts/tag-release.sh <version>  # e.g., 1.2.3
```

4. The [GitHub Action](https://github.com/FusionAuth/fusionauth-node-cli/actions/workflows/publish.yaml) will automatically build and publish to npm when the tag is pushed.

## Contributing

Bug reports and pull requests are welcome on GitHub.

To build this library locally:
```bash
git clone https://github.com/FusionAuth/fusionauth-node-cli &&
cd fusionauth-node-cli;
npm install &&
npm run build;

# now you can use it
npx fusionauth -h;
```

To run commands directly from source during development (without installing globally):
```bash
npm run build && node dist/index.js <command> [options]

# Example:
node dist/index.js check:oauth-2-1 --key <api-key> --host http://localhost:9011
```

To see examples of use: https://fusionauth.io/docs/extend/code/lambdas/testing

## Troubleshooting

If you run this multiple times in a row against a local instance, the number of admin users may be incorrect until you re-index. See [this issue for more](https://github.com/FusionAuth/fusionauth-issues/issues/3271).

## OAuth 2.1 Compliance

The `check:oauth-2-1` command validates your FusionAuth instance against OAuth 2.1 specification requirements ([draft-ietf-oauth-v2-1-15](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-15)).

### Usage

```bash
# Check all applications across all tenants
fusionauth check:oauth-2-1 --key <api-key> --host <url>

# Check a specific application
fusionauth check:oauth-2-1 --key <api-key> --host <url> --application-id <app-id>

# Check all applications in a specific tenant
fusionauth check:oauth-2-1 --key <api-key> --host <url> --tenant-id <tenant-id>

# Enforce strict mode (fail on deprecated grants)
fusionauth check:oauth-2-1 --key <api-key> --host <url> --strict

# Output as JSON
fusionauth check:oauth-2-1 --key <api-key> --host <url> --json

# Show verbose per-application breakdown
fusionauth check:oauth-2-1 --key <api-key> --host <url> --verbose
```

### What It Checks

Only applications with both the `authorization_code` and `refresh_token` grants enabled are checked.

**REQUIRED (causes exit 1 if failed):**
- PKCE enforcement set to "Required" on all applications (§7.5)
- Redirect URI validation set to "ExactMatch" — no wildcards (§4.1.3)
- HTTPS enforcement for all redirect URIs except localhost (§1.5)
- Refresh token rotation enabled via "OneTimeUse" usage policy (§4.3)
- Refresh token revocation on one-time token reuse enabled at the tenant level (§4.3)
- Tenant issuer properly configured — not default "acme.com"

**WARNINGS (informational, does not cause exit 1):**
- DPoP (sender-constrained tokens) available for applications (§1.4.3)
- Authorization code lifetime ≤ 600 seconds (§7.5)
- No deprecated grants enabled — Implicit, Password (§10); use `--strict` to make this a failure

### Known FusionAuth OAuth 2.1 Limitations

FusionAuth does not fully implement all OAuth 2.1 security requirements. The following gaps exist:

1. **Missing `iss` authorization response parameter** ([§7.14](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-15#section-7.14))
   The `iss` authorization response parameter for mix-up mitigation doesn't appear to be supported — use distinct redirect URIs per authorization server as a workaround (§7.14.2). See [fusionauth-issues#1383](https://github.com/FusionAuth/fusionauth-issues/issues/1383).

For more information:
- [OAuth 2.1 Specification (draft-ietf-oauth-v2-1-15)](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-15)
- [FusionAuth OAuth Configuration](https://fusionauth.io/docs/apis/applications)
- [FusionAuth Tenant Configuration](https://fusionauth.io/docs/apis/tenants)

## Signing Key CNSA (Post-Quantum) Compliance

The `check:signing-keys` command retrieves every signing key configured on a FusionAuth instance and checks its algorithm and key length against the NSA's CNSA 1.0 and CNSA 2.0 approved algorithm guidance, as summarized in the advisory ["Immediate Actions to Push Toward Post-Quantum"](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF) (PP-26-4956).

### Usage

```bash
# Check all signing keys against both CNSA 1.0 and CNSA 2.0
fusionauth check:signing-keys --key <api-key> --host <url>

# Check against a single suite
fusionauth check:signing-keys --key <api-key> --host <url> --suite 1.0
fusionauth check:signing-keys --key <api-key> --host <url> --suite 2.0

# Output as JSON
fusionauth check:signing-keys --key <api-key> --host <url> --json

# Also fail on non-compliant keys that aren't currently in use
fusionauth check:signing-keys --key <api-key> --host <url> --strict

# Only print problem keys and the summary
fusionauth check:signing-keys --key <api-key> --host <url> --quiet
```

### Quiet Mode

`-q`/`--quiet` trims the output down to what's actionable: it suppresses this command's header, the educational footer link, and the "Excluded N shadow/Secret key(s)" notes, and hides individual keys that aren't worth your attention:

- A compliant key is always hidden.
- A non-compliant key is hidden too, *unless* it's actually in use (referenced by a tenant, application, identity provider, webhook, or entity type), `--strict` is passed, or the usage scan itself was incomplete (in which case "not in use" can't be trusted, so nothing is hidden on that basis) — matching the same policy that decides the exit code (see "Exit Code and `--strict`" above).

Keys that are still shown use a trimmed, per-key format instead of the full listing: just the algorithm, which tenant(s)/application(s)/identity provider(s)/webhook(s)/entity type(s) reference the key (grouped by type, each entity listed once, omitted entirely if the key isn't in use), and a one-line compliant/non-compliant/unverifiable verdict per suite — no reasons, no key length, no usage field paths. For example:

```
Key: "Default signing key" (76d06816-fd7b-4b43-8cda-50e47767964b)
  Algorithm: HS256
  In use by:
    - tenant(s)
      "assess-testapp-tenant" (79d48709-6d57-568b-8d1b-babec461e8df)
      "Default" (f3376cc5-0a90-4f25-ab82-6ece2fef98f5)
    - application(s)
      "hackfest-mcp" (f708d83a-eafe-4bec-8a8a-327fc64c318c)
      "hackfest-api" (70e23f7a-6fd6-4447-9458-3d771477c9e0)
      "FusionAuth" (3c219e58-ed0e-4b18-ad48-f4f92793ae32)
  ✗ CNSA 1.0 non-compliant
  ⚠ CNSA 2.0 non-compliant
```

The final summary is always printed, even if every key was hidden. `--quiet` has no effect when `--json` is also set. It does *not* suppress the CLI's startup banner (printed to stderr before any command runs).

### What It Checks

For each key, both its **algorithm** and **key/curve length** are evaluated:

**CNSA 1.0** (causes exit 1 for in-use keys that fail; see "Exit Code and `--strict`" below):
- ECDSA using curve P-384 (ES384, 384-bit) or P-521 (ES512, 521-bit) — each checked against its own required curve size, not either/or
- RSA with SHA-384/SHA-512 (RS384/RS512) and a modulus of at least 3072 bits
- HMAC (HS384/HS512) with a key of at least 256 bits — HMAC is a symmetric algorithm and is not vulnerable to Shor's algorithm (which breaks RSA/ECDSA), only to Grover's algorithm, which at most halves its effective security bits. A 256-bit HMAC key retains the post-quantum security margin of AES-256.
- Everything else — ES256 (P-256), RS256 and HS256 (their underlying SHA-256 hash is below CNSA's SHA-384 minimum, regardless of modulus/key size — see the note on HS256 below), EdDSA (Ed25519), RSA/EC/HMAC keys that don't meet the minimum length, and keys with no recognized algorithm — is flagged as non-compliant

**CNSA 2.0** (informational — never causes exit 1):
- Requires ML-DSA-87 (post-quantum) for asymmetric digital signatures. Since FusionAuth does not currently issue post-quantum keys, every ECDSA/RSA/EdDSA key is reported as CNSA 2.0 non-compliant today; this is expected and tracks the industry-wide PQC migration, not a FusionAuth defect.
- HMAC (HS384/HS512) with a key of at least 256 bits is treated as compliant, for the same reason as under CNSA 1.0 — it's a symmetric algorithm, outside Shor's algorithm's reach, and NSA's CNSA 2.0 FAQ confirms SHA-384/SHA-512 remain approved hashes.

A note on HS256: it's flagged non-compliant under both suites because CNSA's published SHA-384 hash minimum applies to "all hashing use" with no stated HMAC exception — this tool follows that literally. It's worth being precise about *why*, though: HMAC's forgery-resistance depends on the underlying hash behaving as a secure PRF, not on its collision resistance, so SHA-256's comparatively weaker collision margin (the reason CNSA requires SHA-384+ for signatures and general hashing) doesn't carry over to HMAC the same way. A 256-bit HMAC-SHA256 key still gives ~128-bit forgery resistance against a quantum adversary. This tool still reports HS256 as non-compliant, since its job is to check against the published standard as written rather than substitute its own cryptanalysis — but the failure reflects a literal reading of the document, not a claim that HS256 is broken.

### Keys FusionAuth Doesn't Report a Length For

FusionAuth doesn't report a `length` for HMAC keys (HS384/HS512), and occasionally doesn't for RSA/EC keys either, so compliance with the suite's minimum key length can't be confirmed from the API response alone. Rather than guessing, these keys are reported as **unverifiable** instead of compliant or non-compliant:

- In the per-key listing, an unverifiable key still shows its name, algorithm, and usage, but no CNSA 1.0/2.0 verdict line for the affected suite(s) — that verdict is intentionally deferred.
- A single consolidated note at the end of the summary lists every unverifiable key together, with guidance on how to resolve it (regenerate the key with an explicit, known-length secret/modulus, or confirm the existing length against your own records).
- In `--json` output, each affected key's `cnsa1`/`cnsa2` object has `"status": "unknown"` (instead of `"compliant"`/`"non_compliant"`) and a `guidance` string, and the top-level `unverifiableKeys` array lists them with the suite(s) affected.
- For exit-code and `--quiet` purposes, an unverifiable key is still treated like a non-compliant one (shown/blocking unless unused) — it just isn't labeled as a confirmed failure.

### Exit Code and `--strict`

By default, a non-compliant CNSA 1.0 key only causes a non-zero exit code if it's actually referenced somewhere (a tenant/application's `jwtConfiguration`, an identity provider, a webhook, or an entity type — see "Key Usage Detection" below). An unused non-compliant key is still reported, but doesn't fail the command, since it isn't signing anything and poses no real exposure.

Pass `--strict` to fail on every CNSA 1.0 non-compliant key, regardless of whether it's in use. CNSA 2.0 non-compliance never affects the exit code, with or without `--strict`, since no FusionAuth key can pass it today (see above).

If the usage scan itself couldn't complete (see "Key Usage Detection" below), every CNSA 1.0 non-compliant key is treated as blocking, the same as `--strict`, even without passing it — when "is this key in use?" can't be answered reliably, it's not safe to let that uncertainty silently exempt a weak key from failing the command.

### Excluded Keys

FusionAuth auto-provisions four fixed-name HMAC keys as infrastructure for client-secret-based ID token signing per the OIDC spec: `OpenID Connect compliant HMAC using SHA-256`, `OpenID Connect compliant HMAC using SHA-384`, `OpenID Connect compliant HMAC using SHA-512`, and `Tenant manager OpenID Connect compliant HMAC using SHA-256`. These names are fixed by FusionAuth and cannot be changed by an admin, and the keys aren't user-manageable — there's no way to rotate, resize, or delete them through normal key management — so they're excluded from the check entirely rather than reported as findings you can't act on.

The exclusion matches on exact name (not a pattern) plus an HMAC key type, so an RSA/EC key can never be excluded via this path. These keys are always excluded from the compliance check, but only the ones actually referenced somewhere are printed (and included as `excludedShadowKeys` in `--json` output) — every FusionAuth tenant has these four keys regardless of whether OIDC client-secret signing is actually used, so listing all of them every run would mostly be noise. This note is shown whether or not `--quiet` is passed, since it only appears when there's something to act on.

The Key API also returns generic `Secret` entries — non-cryptographic stored values (algorithm `None`) that aren't signing/verification keys at all. These are excluded the same way, so they aren't evaluated as (and don't fail as) signing keys with no recognized algorithm. Excluded Secret entries are included as `excludedSecretKeys` in `--json` output, same as the shadow keys above, and are printed in the human-readable listing unless `--quiet` is passed (unlike the shadow key listing, which is always shown).

### Key Usage Detection

For each key, the command also reports whether it's actually referenced anywhere on the instance — a tenant or application's `jwtConfiguration` (access/ID token signing), an identity provider, a webhook's signature configuration, or an entity type — versus just sitting unused. This distinguishes "flagged and actively signing tokens" from "flagged but it's an unused default key with no real exposure."

Usage detection works by scanning tenants, applications, identity providers, webhooks, and entity types for any field that references a key by ID — a singular field like `accessTokenKeyId`, `idTokenKeyId`, `signingKeyId`, or `defaultVerificationKeyId`, or a plural array field like `accessTokenVerificationKeyIds`, `idTokenVerificationKeyIds`, or `verificationKeyIds` (each ID in the array is indexed individually). This covers every field listed in FusionAuth's own ["Find Every Use of a Key"](https://fusionauth.io/docs/security/tokens-and-keys/signing-key-rotation#find-every-use-of-a-key) guide — tenant/application/entity-type JWT configuration, external JWT and SAML v2 identity providers, application SAML v2 configuration, and webhook signature configuration. It's a best-effort static scan of known field names, not a guarantee — if one or more of those lookups doesn't complete (insufficient API key permissions, a server error, a network problem), the result notes that the usage scan is incomplete, "not referenced" results should be treated with caution, and every CNSA 1.0 non-compliant key is conservatively treated as blocking (see "Exit Code and `--strict`" above) rather than silently assumed unused.

Note that FusionAuth's Key API does not always return a `length` for HMAC keys (the secret itself isn't returned by default), which is why some HMAC keys may show up as "length is unknown" even when they're in active use.

For more information, see the NSA advisory ["Immediate Actions to Push Toward Post-Quantum"](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF) (PP-26-4956).

## Signing Key Rotation

FusionAuth does not rotate signing keys automatically — rotation is the admin's responsibility. `signing-key:rotate` and `signing-key:prune` automate the zero-downtime process described in [Signing Key Rotation](https://fusionauth.io/docs/security/tokens-and-keys/signing-key-rotation) and this [community post](https://fusionauth.io/community/forum/topic/3438/how-often-does-fusionauth-rotate-jwt-signing-keys):

1. A new key is generated (or an existing key is reused via `--new-key-id`).
2. The tenant's or application's `accessTokenKeyId`/`idTokenKeyId` is switched to the new key.
3. The old key is added to `accessTokenVerificationKeyIds`/`idTokenVerificationKeyIds` (requires FusionAuth 1.69.0+) so tokens already signed with it keep validating until they expire.
4. Once every token signed by the old key has expired, run `signing-key:prune` to delete it.

`signing-key:rotate` never deletes the old key — that's a separate, explicit step.

### Usage

```bash
# Rotate both access and id token signing keys for a tenant, generating a new key
# with the same algorithm/length as the old one
fusionauth signing-key:rotate --key <api-key> --host <url> --target tenant --id <tenant-id> --old-key-id <old-key-id>

# Rotate an application's keys, reusing an already-created key instead of generating one
fusionauth signing-key:rotate --key <api-key> --host <url> --target application --id <application-id> --old-key-id <old-key-id> --new-key-id <new-key-id>

# Only rotate the access token (or id token) signing key
fusionauth signing-key:rotate --key <api-key> --host <url> --target tenant --id <tenant-id> --old-key-id <old-key-id> --access-token-only
fusionauth signing-key:rotate --key <api-key> --host <url> --target tenant --id <tenant-id> --old-key-id <old-key-id> --id-token-only

# Generate the new key with an explicit name/algorithm/length instead of inheriting the old key's
fusionauth signing-key:rotate --key <api-key> --host <url> --target tenant --id <tenant-id> --old-key-id <old-key-id> --name "2026 Rotation" --algorithm RS384 --length 3072

# Find (and, after confirmation, delete) signing keys no longer referenced by any
# tenant, application, identity provider, webhook, or entity type
fusionauth signing-key:prune --key <api-key> --host <url>

# Skip the confirmation prompt (e.g. in scripts/CI)
fusionauth signing-key:prune --key <api-key> --host <url> --yes
```

`signing-key:prune` refuses to delete anything if its usage scan (tenants, applications, identity providers, webhooks, entity types) was incomplete, since "unused" can't be trusted in that case. FusionAuth-managed OpenID Connect shadow keys and generic `Secret`-type entries are excluded from candidates, same as `check:signing-keys`.

