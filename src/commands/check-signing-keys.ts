import {Command, Option} from "@commander-js/extra-typings";
import {FusionAuthClient, Key, KeyAlgorithm, KeyType} from '@fusionauth/typescript-client';
import chalk from "chalk";
import {errorAndExit, logEvent} from '../utils.js';
import {apiKeyOption, hostOption} from "../options.js";

// -- Types ---------------------------------------------------------------

/** Which CNSA suite(s) a key is being evaluated against. */
export type CnsaSuite = 'CNSA 1.0' | 'CNSA 2.0';

export interface SuiteEvaluation {
    suite: CnsaSuite;
    /** True only when status is 'compliant'. Kept so existing exit-code/quiet-mode/filter logic (which only needs pass/fail) doesn't have to special-case 'unknown'. */
    compliant: boolean;
    /**
     * 'compliant': meets the suite's requirements.
     * 'non_compliant': confirmed to fail the suite's requirements.
     * 'unknown': FusionAuth doesn't report enough information (HMAC secret
     * length, or an RSA/EC key's modulus/curve length) to confirm compliance
     * either way. Treated the same as 'non_compliant' for exit-code and
     * --quiet filtering purposes, since an unverifiable key can't be trusted,
     * but called out separately in output so it isn't mistaken for a
     * confirmed failure.
     */
    status: 'compliant' | 'non_compliant' | 'unknown';
    /** Human-readable reasons the key failed or couldn't be verified. Empty when compliant. */
    reasons: string[];
    /** Suggested next step to resolve an 'unknown' status. Unset otherwise. */
    guidance?: string;
}

export interface KeyEvaluation {
    key: Key;
    name: string;
    id: string;
    algorithm: string;
    length: number | null;
    cnsa1: SuiteEvaluation;
    cnsa2: SuiteEvaluation;
    usages: KeyUsage[];
    inUse: boolean;
}

/** A single place a key ID was found referenced in another FusionAuth configuration object. */
export interface KeyUsage {
    entityType: 'tenant' | 'application' | 'identityProvider' | 'webhook' | 'entityType';
    entityId: string;
    entityName: string;
    /** Dotted path to the field that referenced the key, e.g. "jwtConfiguration.accessTokenKeyId". */
    field: string;
}

interface JsonOutput {
    compliant: boolean;
    keysChecked: number;
    excludedShadowKeyCount: number;
    excludedShadowKeys: Array<{ id: string; name: string }>;
    excludedSecretKeyCount: number;
    excludedSecretKeys: Array<{ id: string; name: string }>;
    /** Keys whose compliance couldn't be confirmed either way (see SuiteEvaluation's 'unknown' status) for at least one in-scope suite. */
    unverifiableKeys: Array<{ id: string; name: string; algorithm: string; length: number | null; suites: CnsaSuite[] }>;
    suite: CnsaSuite | 'both';
    strict: boolean;
    source: string;
    usageScanIncomplete: boolean;
    keys: Array<{
        id: string;
        name: string;
        algorithm: string;
        length: number | null;
        cnsa1: SuiteEvaluation;
        cnsa2: SuiteEvaluation;
        inUse: boolean;
        usages: KeyUsage[];
    }>;
}

// -- Options ---------------------------------------------------------------

const suiteOption = new Option(
    '--suite <suite>',
    'Only check against a single CNSA suite'
).choices(['1.0', '2.0']);

const jsonOption = new Option(
    '--json',
    'Output results as JSON'
).default(false);

const strictOption = new Option(
    '--strict',
    'Also fail on CNSA 1.0 non-compliant keys that are not currently referenced by any tenant, application, identity provider, webhook, or entity type (by default, only in-use keys affect the exit code)'
).default(false);

const quietOption = new Option(
    '-q, --quiet',
    'Only print non-compliant/unverifiable keys and the summary, each trimmed to algorithm, the tenant(s)/application(s)/etc. that reference it, and a one-line verdict per suite — no reasons, length, or field paths. Suppresses this command\'s header, compliant-key detail, and footer links. Ignored when --json is set. Does not suppress the CLI\'s startup banner (printed to stderr before any command runs).'
).default(false);

// -- Reference ---------------------------------------------------------------

/**
 * Reference: NSA "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956, December 2026),
 * Appendix: CNSA 2.0 and CNSA 1.0 Algorithms (CSA_Immediate_Actions_Push_Toward_PQC.PDF).
 */
export const NSA_GUIDANCE_REFERENCE = 'NSA PP-26-4956, "Immediate Actions to Push Toward Post-Quantum" (December 2026)';

const CNSA1_MIN_RSA_MODULUS_BITS = 3072;
/**
 * Minimum HMAC key length (in bits) required to match the CNSA symmetric-key bar
 * (AES-256). HMAC is a symmetric primitive — it is not vulnerable to Shor's
 * algorithm (which breaks RSA/ECDSA via factoring/discrete log), only to Grover's
 * algorithm, which gives at most a quadratic speedup. A 256-bit HMAC key retains
 * ~128-bit security against a quantum adversary, matching AES-256's post-quantum
 * security margin.
 */
const CNSA_MIN_HMAC_KEY_BITS = 256;

/**
 * FusionAuth auto-provisions these as infrastructure to support client-secret-based
 * ID token signing per the OpenID Connect spec (the client secret itself is the
 * HMAC key): one named-SHA-256/384/512 triplet per tenant, plus one more for the
 * built-in Tenant Manager tenant. Their names are fixed by FusionAuth and cannot
 * be changed by an admin, so an exact name match is reliable here — unlike a
 * suffix/pattern match, it can't also catch a user's own key that happens to be
 * named similarly. They are not user-manageable — there's no way to rotate,
 * resize, or delete them through normal key management — so they're excluded
 * entirely from the compliance check rather than reported as findings the user
 * can't act on.
 *
 * The HMAC type check is extra defense in depth: it guarantees an RSA/EC key can
 * never be excluded via this path, even in the (currently impossible) event one
 * somehow carried one of these exact names. Only the ones actually referenced
 * somewhere are surfaced in the output (see excludedShadowKeys) — unused shadow
 * keys exist on every tenant/instance regardless of whether OIDC client-secret
 * signing is actually used, so listing all of them would mostly be noise.
 */
const OPENID_CONNECT_SHADOW_KEY_NAMES = new Set([
    'OpenID Connect compliant HMAC using SHA-256',
    'OpenID Connect compliant HMAC using SHA-384',
    'OpenID Connect compliant HMAC using SHA-512',
    'Tenant manager OpenID Connect compliant HMAC using SHA-256',
]);

export function isOpenIdConnectShadowKey(key: Key): boolean {
    return key.type === KeyType.HMAC && OPENID_CONNECT_SHADOW_KEY_NAMES.has(key.name ?? '');
}

/**
 * The Key API also returns generic `Secret` entries: non-cryptographic stored
 * values (algorithm "None") that aren't signing/verification keys at all. If
 * these aren't filtered out, they're evaluated as failing signing keys (no
 * recognized algorithm), which can make `--strict`/in-use checks fail even
 * when every actual signing key is CNSA-compliant. They're excluded from the
 * check entirely, the same as the OpenID Connect shadow keys.
 */
export function isNonSigningSecret(key: Key): boolean {
    return key.type === KeyType.Secret;
}

// -- Evaluation --------------------------------------------------------------

/**
 * Evaluates a single FusionAuth signing key against CNSA 1.0.
 *
 * CNSA 1.0 (Table II) approves:
 *  - ECDSA using Curve P-384 (384-bit, ES384) or, per the advisory's inventory
 *    guidance, Curve P-521 (521-bit, ES512)
 *  - RSA with a minimum 3072-bit modulus and SHA-384/SHA-512 (RS384/RS512).
 *    RS256 always fails: its SHA-256 hash is below CNSA's SHA-384 minimum,
 *    regardless of modulus size.
 *  - HMAC, as a symmetric algorithm, is not vulnerable to Shor's algorithm and is
 *    treated as compliant when it uses an approved hash (SHA-384 or SHA-512 —
 *    CNSA's minimum hash size) and a key of at least 256 bits (CNSA's symmetric
 *    key minimum). HMAC-SHA256 (HS256) fails this literal reading of CNSA 1.0
 *    (which specifies SHA-384/512 for all hashing use, with no HMAC carve-out) —
 *    even though HMAC's forgery-resistance relies on PRF/MAC security rather
 *    than the hash's collision resistance, so SHA-256's weaker collision margin
 *    doesn't carry over to HMAC the same way it does for signatures.
 * It does not approve EdDSA or elliptic curves other than P-384/P-521.
 */
export function evaluateCnsa1(algorithm: string | undefined, length: number | null | undefined): SuiteEvaluation {
    const reasons: string[] = [];
    let status: 'compliant' | 'non_compliant' | 'unknown' = 'compliant';
    let guidance: string | undefined;

    switch (algorithm) {
        case KeyAlgorithm.ES256:
            reasons.push('ECDSA with curve P-256 (ES256) is not approved; CNSA 1.0 requires Curve P-384 (or P-521).');
            status = 'non_compliant';
            break;
        case KeyAlgorithm.ES384:
            if (length == null) {
                reasons.push('ECDSA key length is unknown; unable to confirm it is on Curve P-384 (384 bits) as required for ES384.');
                status = 'unknown';
                guidance = 'Regenerate via Key Master or the Generate a Key API on Curve P-384, or confirm the existing curve/length against your own records.';
            } else if (length !== 384) {
                reasons.push(`ECDSA key length is ${length} bits; expected 384 bits (Curve P-384) for ES384.`);
                status = 'non_compliant';
            }
            break;
        case KeyAlgorithm.ES512:
            if (length == null) {
                reasons.push('ECDSA key length is unknown; unable to confirm it is on Curve P-521 (521 bits) as required for ES512.');
                status = 'unknown';
                guidance = 'Regenerate via Key Master or the Generate a Key API on Curve P-521, or confirm the existing curve/length against your own records.';
            } else if (length !== 521) {
                reasons.push(`ECDSA key length is ${length} bits; expected 521 bits (Curve P-521) for ES512.`);
                status = 'non_compliant';
            }
            break;
        case KeyAlgorithm.RS256:
            reasons.push('RS256 uses SHA-256, which is below CNSA 1.0\'s SHA-384 minimum hash size; use RS384 or RS512 instead (with a modulus of at least 3072 bits).');
            status = 'non_compliant';
            break;
        case KeyAlgorithm.RS384:
        case KeyAlgorithm.RS512:
            if (length == null) {
                reasons.push('RSA key modulus length is unknown; unable to confirm it meets the 3072-bit minimum.');
                status = 'unknown';
                guidance = `Regenerate via Key Master or the Generate a Key API with an explicit modulus of at least ${CNSA1_MIN_RSA_MODULUS_BITS} bits, or confirm the existing modulus length against your own records.`;
            } else if (length < CNSA1_MIN_RSA_MODULUS_BITS) {
                reasons.push(`RSA modulus is ${length} bits; CNSA 1.0 requires a minimum of ${CNSA1_MIN_RSA_MODULUS_BITS} bits.`);
                status = 'non_compliant';
            }
            break;
        case KeyAlgorithm.HS256:
            reasons.push('HS256 is non-compliant: CNSA 1.0 specifies SHA-384/512 for all hashing use, including inside HMAC. (Note: this is a literal reading of the published standard, not a statement that HS256 is cryptographically broken — HMAC\'s forgery-resistance depends on PRF/MAC security, not the hash\'s collision resistance, so SHA-256\'s weaker collision margin doesn\'t carry over the same way it does for signatures.) Use HS384 or HS512 to match the standard.');
            status = 'non_compliant';
            break;
        case KeyAlgorithm.HS384:
        case KeyAlgorithm.HS512:
            if (length == null) {
                reasons.push(`HMAC key length is unknown; FusionAuth does not report a length for HMAC keys, so compliance with the ${CNSA_MIN_HMAC_KEY_BITS}-bit minimum can't be confirmed.`);
                status = 'unknown';
                guidance = `Regenerate in Key Master with an explicit secret of at least ${CNSA_MIN_HMAC_KEY_BITS} bits (32+ random bytes), or confirm the existing secret's length against your own records — FusionAuth doesn't enforce a minimum HMAC secret length.`;
            } else if (length < CNSA_MIN_HMAC_KEY_BITS) {
                reasons.push(`HMAC key is ${length} bits; CNSA requires a minimum of ${CNSA_MIN_HMAC_KEY_BITS} bits (matching the AES-256 symmetric-key bar).`);
                status = 'non_compliant';
            }
            break;
        case KeyAlgorithm.Ed25519:
            reasons.push('EdDSA (Ed25519) is explicitly called out as not approved under CNSA 1.0 or CNSA 2.0.');
            status = 'non_compliant';
            break;
        case KeyAlgorithm.None:
        case undefined:
            reasons.push('Key has no recognized signing algorithm.');
            status = 'non_compliant';
            break;
        default:
            reasons.push(`Algorithm "${algorithm}" is not recognized against the CNSA 1.0 approved algorithm list.`);
            status = 'non_compliant';
    }

    return {
        suite: 'CNSA 1.0',
        compliant: status === 'compliant',
        status,
        reasons,
        guidance,
    };
}

/**
 * Evaluates a single FusionAuth signing key against CNSA 2.0.
 *
 * CNSA 2.0 (Table I) requires ML-DSA-87 for asymmetric digital signatures (with
 * LMS/XMSS allowed specifically for firmware/software signing). FusionAuth does
 * not currently issue ML-DSA, LMS, or XMSS keys, so every asymmetric algorithm
 * (ECDSA, RSA, EdDSA) is reported as non-compliant with CNSA 2.0.
 *
 * HMAC is treated the same as under CNSA 1.0: as a symmetric primitive it is not
 * at risk from Shor's algorithm, and NSA's CNSA 2.0 FAQ confirms SHA-384/SHA-512
 * remain approved hashes. So HS384/HS512 with a key of at least 256 bits are
 * compliant; HS256 is not, per a literal reading of CNSA 2.0's SHA-384 hash
 * minimum, even though that minimum's rationale (collision resistance) doesn't
 * actually bear on HMAC's forgery-resistance the way it does for signatures.
 */
export function evaluateCnsa2(algorithm: string | undefined, length: number | null | undefined): SuiteEvaluation {
    switch (algorithm) {
        case KeyAlgorithm.HS256:
            return {
                suite: 'CNSA 2.0',
                compliant: false,
                status: 'non_compliant',
                reasons: ['HS256 is non-compliant: CNSA 2.0 specifies SHA-384/512 for all hashing use, including inside HMAC. (Note: this is a literal reading of the published standard, not a statement that HS256 is cryptographically broken — HMAC\'s forgery-resistance depends on PRF/MAC security, not the hash\'s collision resistance, so SHA-256\'s weaker collision margin doesn\'t carry over the same way it does for signatures.) Use HS384 or HS512 to match the standard.'],
            };
        case KeyAlgorithm.HS384:
        case KeyAlgorithm.HS512: {
            if (length == null) {
                return {
                    suite: 'CNSA 2.0',
                    compliant: false,
                    status: 'unknown',
                    reasons: [`HMAC key length is unknown; FusionAuth does not report a length for HMAC keys, so compliance with the ${CNSA_MIN_HMAC_KEY_BITS}-bit minimum can't be confirmed.`],
                    guidance: `Regenerate in Key Master with an explicit secret of at least ${CNSA_MIN_HMAC_KEY_BITS} bits (32+ random bytes), or confirm the existing secret's length against your own records — FusionAuth doesn't enforce a minimum HMAC secret length.`,
                };
            }
            if (length < CNSA_MIN_HMAC_KEY_BITS) {
                return {
                    suite: 'CNSA 2.0',
                    compliant: false,
                    status: 'non_compliant',
                    reasons: [`HMAC key is ${length} bits; CNSA requires a minimum of ${CNSA_MIN_HMAC_KEY_BITS} bits (matching the AES-256 symmetric-key bar).`],
                };
            }
            return {
                suite: 'CNSA 2.0',
                compliant: true,
                status: 'compliant',
                reasons: [],
            };
        }
        default:
            return {
                suite: 'CNSA 2.0',
                compliant: false,
                status: 'non_compliant',
                reasons: [`Algorithm "${algorithm ?? 'none'}" is not a post-quantum algorithm; CNSA 2.0 requires ML-DSA-87 for asymmetric digital signatures.`],
            };
    }
}

export function evaluateKey(key: Key, usageIndex?: Map<string, KeyUsage[]>): KeyEvaluation {
    const algorithm = key.algorithm ?? 'None';
    const length = key.length ?? null;
    const usages = (key.id && usageIndex?.get(key.id)) || [];

    return {
        key,
        name: key.name || 'Unnamed Key',
        id: key.id || 'unknown',
        algorithm,
        length,
        cnsa1: evaluateCnsa1(algorithm, length),
        cnsa2: evaluateCnsa2(algorithm, length),
        usages,
        inUse: usages.length > 0,
    };
}

// -- Key usage detection -------------------------------------------------------

/**
 * Recursively walks a FusionAuth configuration object (tenant, application,
 * identity provider, webhook, entity type, etc.) looking for fields that
 * reference a signing/verification key by ID — a field named "keyId" or
 * ending in "KeyId" (e.g. accessTokenKeyId, idTokenKeyId, signingKeyId,
 * defaultVerificationKeyId, requestSigningKeyId, keyTransportEncryptionKeyId),
 * or a field named "keyIds" or ending in "KeyIds" holding an array of key IDs
 * (e.g. accessTokenVerificationKeyIds, idTokenVerificationKeyIds,
 * verificationKeyIds — see the 1.69.0 key configuration update guide).
 *
 * This is a best-effort static scan: it covers every key reference field
 * exposed by the FusionAuth TypeScript client at the time of writing, but new
 * fields added in future FusionAuth versions won't be found until this list
 * (effectively, the "*KeyId"/"*KeyIds" naming convention) is confirmed to
 * still hold.
 */
const KEY_ID_FIELD_PATTERN = /(^keyId$|KeyId$)/i;
const KEY_IDS_FIELD_PATTERN = /(^keyIds$|KeyIds$)/i;

function walkForKeyIds(
    value: unknown,
    path: string,
    onFound: (keyId: string, path: string) => void,
    depth = 0
): void {
    if (value == null || typeof value !== 'object' || depth > 12) {
        return;
    }

    if (Array.isArray(value)) {
        value.forEach((item, i) => walkForKeyIds(item, `${path}[${i}]`, onFound, depth + 1));
        return;
    }

    for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
        const fieldPath = path ? `${path}.${field}` : field;
        if (typeof fieldValue === 'string' && fieldValue && KEY_ID_FIELD_PATTERN.test(field)) {
            onFound(fieldValue, fieldPath);
        } else if (Array.isArray(fieldValue) && KEY_IDS_FIELD_PATTERN.test(field)) {
            fieldValue.forEach((keyId, i) => {
                if (typeof keyId === 'string' && keyId) {
                    onFound(keyId, `${fieldPath}[${i}]`);
                }
            });
        } else if (fieldValue != null && typeof fieldValue === 'object') {
            walkForKeyIds(fieldValue, fieldPath, onFound, depth + 1);
        }
    }
}

interface UsageSource {
    entityType: KeyUsage['entityType'];
    id: string;
    name: string;
    data: unknown;
}

/** Builds an index of keyId -> every place it was found referenced across the given entities. */
export function buildKeyUsageIndex(sources: UsageSource[]): Map<string, KeyUsage[]> {
    const index = new Map<string, KeyUsage[]>();

    for (const source of sources) {
        walkForKeyIds(source.data, '', (keyId, field) => {
            const existing = index.get(keyId) ?? [];
            existing.push({
                entityType: source.entityType,
                entityId: source.id,
                entityName: source.name,
                field,
            });
            index.set(keyId, existing);
        });
    }

    return index;
}

// -- Suite filter helper -------------------------------------------------------

const USAGE_GROUP_ORDER: KeyUsage['entityType'][] = ['tenant', 'application', 'identityProvider', 'webhook', 'entityType'];

const USAGE_GROUP_LABELS: Record<KeyUsage['entityType'], string> = {
    tenant: 'tenant(s)',
    application: 'application(s)',
    identityProvider: 'identity provider(s)',
    webhook: 'webhook(s)',
    entityType: 'entity type(s)',
};

/**
 * Groups a key's usages by entity type for the trimmed --quiet listing, deduping
 * so an entity referencing the key via more than one field (e.g. both
 * accessTokenKeyId and idTokenKeyId on the same application) is only listed once.
 */
export function groupUsagesByEntityType(usages: KeyUsage[]): Array<{ entityType: KeyUsage['entityType']; label: string; entities: Array<{ id: string; name: string }> }> {
    const byType = new Map<KeyUsage['entityType'], Map<string, string>>();

    for (const usage of usages) {
        const entities = byType.get(usage.entityType) ?? new Map<string, string>();
        entities.set(usage.entityId, usage.entityName);
        byType.set(usage.entityType, entities);
    }

    return USAGE_GROUP_ORDER
        .filter(entityType => byType.has(entityType))
        .map(entityType => ({
            entityType,
            label: USAGE_GROUP_LABELS[entityType],
            entities: Array.from(byType.get(entityType)!.entries()).map(([id, name]) => ({id, name})),
        }));
}

export function resolveSuiteFilter(suite?: string): CnsaSuite | 'both' {
    return suite === '1.0' ? 'CNSA 1.0' : suite === '2.0' ? 'CNSA 2.0' : 'both';
}

export function isRelevantlyCompliant(evalResult: KeyEvaluation, suiteFilter: CnsaSuite | 'both'): boolean {
    if (suiteFilter === 'CNSA 1.0') return evalResult.cnsa1.compliant;
    if (suiteFilter === 'CNSA 2.0') return evalResult.cnsa2.compliant;
    return evalResult.cnsa1.compliant && evalResult.cnsa2.compliant;
}

/**
 * Keys whose compliance couldn't be confirmed either way for at least one
 * in-scope suite (status 'unknown' — see SuiteEvaluation), along with which
 * suite(s) are unverifiable for each. Used to surface a single consolidated
 * "review manually" note instead of repeating per-key caveats.
 */
export function computeUnverifiableKeys(
    evaluations: KeyEvaluation[],
    suiteFilter: CnsaSuite | 'both'
): Array<{ key: KeyEvaluation; suites: CnsaSuite[] }> {
    return evaluations
        .map(key => {
            const suites: CnsaSuite[] = [];
            if ((suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') && key.cnsa1.status === 'unknown') suites.push('CNSA 1.0');
            if ((suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') && key.cnsa2.status === 'unknown') suites.push('CNSA 2.0');
            return {key, suites};
        })
        .filter(({suites}) => suites.length > 0);
}

/**
 * Whether a key should be printed in --quiet mode. Quiet mode's purpose is to
 * hide noise, not signal: a compliant key is always hidden, and a non-compliant
 * key is hidden too *unless* it's actually in use (referenced by a tenant,
 * application, identity provider, webhook, or entity type), --strict was
 * passed, or the usage scan itself was incomplete (in which case "not in use"
 * can't be trusted, so nothing is hidden on that basis). This mirrors
 * isBlockingFailure's policy, but applies it to what's shown rather than to the
 * exit code, and considers whichever suite(s) are in scope for --suite rather
 * than only CNSA 1.0.
 */
export function shouldShowInQuietMode(
    evalResult: KeyEvaluation,
    suiteFilter: CnsaSuite | 'both',
    strict: boolean,
    usageScanIncomplete: boolean = false
): boolean {
    const nonCompliant = suiteFilter === 'CNSA 2.0'
        ? !evalResult.cnsa2.compliant
        : suiteFilter === 'CNSA 1.0'
            ? !evalResult.cnsa1.compliant
            : !evalResult.cnsa1.compliant || !evalResult.cnsa2.compliant;

    if (!nonCompliant) {
        return false;
    }

    return strict || usageScanIncomplete || evalResult.inUse;
}

/**
 * Determines whether a non-compliant key should count toward the command's
 * blocking/exit-code decision. CNSA 2.0 non-compliance is never blocking (see
 * evaluateCnsa2). CNSA 1.0 non-compliance only blocks when the key is actually
 * in use, unless --strict is passed (every non-compliant key blocks regardless
 * of usage) or the usage scan was incomplete — if one or more of the
 * tenant/application/identity-provider/webhook/entity-type lookups failed,
 * "not in use" can't be trusted, so it would be unsafe to let that silently
 * exempt a non-compliant key from blocking.
 */
export function isBlockingFailure(
    evalResult: KeyEvaluation,
    suiteFilter: CnsaSuite | 'both',
    strict: boolean,
    usageScanIncomplete: boolean = false
): boolean {
    if (suiteFilter === 'CNSA 2.0') return false;
    if (evalResult.cnsa1.compliant) return false;
    return strict || usageScanIncomplete || evalResult.inUse;
}

export interface CheckSigningKeysResult {
    success: boolean;
    error?: string;
    evaluations?: KeyEvaluation[];
    suiteFilter?: CnsaSuite | 'both';
    allCompliant?: boolean;
    /** True if one or more usage-source lookups (tenants, applications, etc.) failed, so "not in use" results may be incomplete. */
    usageScanIncomplete?: boolean;
    /** Number of FusionAuth-managed OpenID Connect shadow keys excluded from the check that are actually in use (unused shadow keys exist regardless of usage, so they aren't counted or listed). */
    excludedShadowKeyCount?: number;
    /** The excluded, in-use shadow keys themselves (id/name), so the exclusion can be audited rather than taken on faith. */
    excludedShadowKeys?: Array<{ id: string; name: string }>;
    /** Number of generic (non-signing) Secret-type key entries excluded from the check. */
    excludedSecretKeyCount?: number;
    /** The excluded Secret-type entries themselves (id/name), so the exclusion can be audited rather than taken on faith. */
    excludedSecretKeys?: Array<{ id: string; name: string }>;
    /** True if any evaluated key should cause a non-zero exit code, per the --strict policy (see isBlockingFailure). */
    hasBlockingFailures?: boolean;
}

/**
 * Retrieves every signing key from a FusionAuth instance and evaluates each one
 * against CNSA 1.0/2.0. Also retrieves tenants, applications, identity providers,
 * webhooks, and entity types to determine whether each key is actively referenced
 * anywhere, so "flagged" doesn't get confused with "actually in use". Pure data
 * retrieval + evaluation, with no console output or process.exit, so it can be
 * exercised directly in tests.
 */
export async function executeCheckSigningKeys(options: {
    key: string;
    host: string;
    suite?: string;
    strict?: boolean;
}): Promise<CheckSigningKeysResult> {
    const {key: apiKey, host, suite, strict = false} = options;
    const suiteFilter = resolveSuiteFilter(suite);

    const client = new FusionAuthClient(apiKey, host);

    try {
        const keysResponse = await client.retrieveKeys();

        if (!keysResponse.wasSuccessful() || !keysResponse.response.keys) {
            return {success: false, error: 'Failed to retrieve keys.'};
        }

        // Usage lookups are best-effort: an API key without permission to one of
        // these resources shouldn't prevent the compliance check itself from
        // running, it just means usage detection may be incomplete.
        const [tenantsResult, applicationsResult, identityProvidersResult, webhooksResult, entityTypesResult] =
            await Promise.allSettled([
                client.retrieveTenants(),
                client.retrieveApplications(),
                client.retrieveIdentityProviders(),
                client.retrieveWebhooks(),
                client.retrieveEntityTypes(),
            ]);

        const sources: UsageSource[] = [];
        let usageScanIncomplete = false;

        const addSources = <T>(
            result: PromiseSettledResult<{ wasSuccessful(): boolean; response: T } | any>,
            entityType: KeyUsage['entityType'],
            getItems: (response: T) => Array<{ id?: string; name?: string; description?: string }> | undefined
        ) => {
            if (result.status !== 'fulfilled' || !result.value.wasSuccessful()) {
                usageScanIncomplete = true;
                return;
            }
            const items = getItems(result.value.response) || [];
            for (const item of items) {
                sources.push({
                    entityType,
                    id: item.id || 'unknown',
                    name: item.name || item.description || 'Unnamed',
                    data: item,
                });
            }
        };

        addSources(tenantsResult, 'tenant', (r: any) => r.tenants);
        addSources(applicationsResult, 'application', (r: any) => r.applications);
        addSources(identityProvidersResult, 'identityProvider', (r: any) => r.identityProviders);
        addSources(webhooksResult, 'webhook', (r: any) => r.webhooks);
        addSources(entityTypesResult, 'entityType', (r: any) => r.entityTypes);

        const usageIndex = buildKeyUsageIndex(sources);
        const checkableKeys = keysResponse.response.keys.filter(k => !isOpenIdConnectShadowKey(k) && !isNonSigningSecret(k));
        const excludedShadowKeys = keysResponse.response.keys
            .filter(k => isOpenIdConnectShadowKey(k) && !!k.id && (usageIndex.get(k.id)?.length ?? 0) > 0)
            .map(k => ({id: k.id || 'unknown', name: k.name || 'Unnamed Key'}));
        const excludedShadowKeyCount = excludedShadowKeys.length;
        const excludedSecretKeys = keysResponse.response.keys
            .filter(k => isNonSigningSecret(k))
            .map(k => ({id: k.id || 'unknown', name: k.name || 'Unnamed Key'}));
        const excludedSecretKeyCount = excludedSecretKeys.length;
        const evaluations = checkableKeys.map(k => evaluateKey(k, usageIndex));
        const allCompliant = evaluations.every(e => isRelevantlyCompliant(e, suiteFilter));
        const hasBlockingFailures = evaluations.some(e => isBlockingFailure(e, suiteFilter, strict, usageScanIncomplete));

        return {
            success: true,
            evaluations,
            suiteFilter,
            allCompliant,
            usageScanIncomplete,
            excludedShadowKeyCount,
            excludedShadowKeys,
            excludedSecretKeyCount,
            excludedSecretKeys,
            hasBlockingFailures,
        };
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return {success: false, error: `Failed to retrieve keys: ${message}`};
    }
}

// -- Main Action -------------------------------------------------------------

/** Single-line compliance status for a suite, used by --quiet's trimmed per-key output. */
function printComplianceStatusLine(suite: CnsaSuite, evalResult: SuiteEvaluation): string {
    const label = suite === 'CNSA 1.0' ? '✗ CNSA 1.0 non-compliant' : '⚠ CNSA 2.0 non-compliant';
    const color = suite === 'CNSA 1.0' ? chalk.red : chalk.yellow;

    switch (evalResult.status) {
        case 'compliant':
            return chalk.green(`  ✓ ${suite} compliant`);
        case 'non_compliant':
            return color(`  ${label}`);
        case 'unknown':
            return chalk.yellow(`  ? ${suite} unverifiable (length unknown)`);
    }
}

const action = async function (options: {
    key: string;
    host: string;
    suite?: string;
    json?: boolean;
    strict?: boolean;
    quiet?: boolean;
}) {
    logEvent('cli command check:signing-keys')
    const {host, json, strict = false} = options;
    const jsonOutput = json ?? false;
    // --quiet only affects human-readable output; --json is already machine-consumable.
    const quiet = (options.quiet ?? false) && !jsonOutput;

    if (!jsonOutput && !quiet) {
        console.log(chalk.blue(`Checking signing keys on ${host} against NSA CNSA guidance...`));
        console.log(chalk.blue(`Reference: NSA "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956)\n`));
    }

    try {
        const result = await executeCheckSigningKeys(options);
        if (!result.success || !result.evaluations || !result.suiteFilter) {
            errorAndExit(result.error ?? 'Failed to retrieve keys.');
            return;
        }

        const {
            evaluations,
            suiteFilter,
            allCompliant = false,
            usageScanIncomplete = false,
            excludedShadowKeyCount = 0,
            excludedShadowKeys = [],
            excludedSecretKeyCount = 0,
            excludedSecretKeys = [],
            hasBlockingFailures = false,
        } = result;

        if (jsonOutput) {
            const output: JsonOutput = {
                compliant: allCompliant,
                keysChecked: evaluations.length,
                excludedShadowKeyCount,
                excludedShadowKeys,
                excludedSecretKeyCount,
                excludedSecretKeys,
                unverifiableKeys: computeUnverifiableKeys(evaluations, suiteFilter).map(({key, suites}) => ({
                    id: key.id,
                    name: key.name,
                    algorithm: key.algorithm,
                    length: key.length,
                    suites,
                })),
                suite: suiteFilter,
                strict,
                source: 'NSA Immediate Actions to Push Toward Post-Quantum (PP-26-4956, December 2026)',
                usageScanIncomplete,
                keys: evaluations.map(e => ({
                    id: e.id,
                    name: e.name,
                    algorithm: e.algorithm,
                    length: e.length,
                    cnsa1: e.cnsa1,
                    cnsa2: e.cnsa2,
                    inUse: e.inUse,
                    usages: e.usages,
                })),
            };
            console.log(JSON.stringify(output, null, 2));
        } else {
            if (excludedShadowKeyCount > 0) {
                console.log(chalk.gray(`Excluded ${excludedShadowKeyCount} FusionAuth-managed OpenID Connect shadow key(s) that are in use (not user-manageable; matched by name and HMAC type):`));
                for (const excluded of excludedShadowKeys) {
                    console.log(chalk.gray(`  - "${excluded.name}" (${excluded.id})`));
                }
            }

            if (excludedSecretKeyCount > 0 && !quiet) {
                console.log(chalk.gray(`Excluded ${excludedSecretKeyCount} generic Secret-type key(s) (not signing keys):`));
                for (const excluded of excludedSecretKeys) {
                    console.log(chalk.gray(`  - "${excluded.name}" (${excluded.id})`));
                }
            }

            if (evaluations.length === 0) {
                console.log(chalk.yellow('No signing keys found.'));
            }

            const keysToPrint = quiet ? evaluations.filter(e => shouldShowInQuietMode(e, suiteFilter, strict, usageScanIncomplete)) : evaluations;

            for (const e of keysToPrint) {
                console.log(chalk.cyan(`\nKey: "${e.name}" (${e.id})`));

                if (quiet) {
                    console.log(chalk.cyan(`  Algorithm: ${e.algorithm}`));

                    if (e.inUse) {
                        console.log(chalk.cyan(`  In use by:`));
                        for (const group of groupUsagesByEntityType(e.usages)) {
                            console.log(chalk.cyan(`    - ${group.label}`));
                            for (const entity of group.entities) {
                                console.log(chalk.cyan(`      "${entity.name}" (${entity.id})`));
                            }
                        }
                    }

                    if (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') {
                        console.log(printComplianceStatusLine('CNSA 1.0', e.cnsa1));
                    }
                    if (suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') {
                        console.log(printComplianceStatusLine('CNSA 2.0', e.cnsa2));
                    }
                    continue;
                }

                console.log(chalk.cyan(`  Algorithm: ${e.algorithm}${e.length != null ? `, Length: ${e.length} bits` : ''}`));

                if (e.inUse) {
                    console.log(chalk.cyan(`  In use by:`));
                    for (const usage of e.usages) {
                        console.log(chalk.cyan(`    - ${usage.entityType} "${usage.entityName}" (${usage.entityId}): ${usage.field}`));
                    }
                } else {
                    console.log(chalk.gray(`  Not referenced by any tenant, application, identity provider, webhook, or entity type${usageScanIncomplete ? ' (usage scan incomplete — see note below)' : ''}`));
                }

                if (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') {
                    if (e.cnsa1.status === 'compliant') {
                        console.log(chalk.green(`  ✓ CNSA 1.0 compliant`));
                    } else if (e.cnsa1.status === 'non_compliant') {
                        console.log(chalk.red(`  ✗ CNSA 1.0 non-compliant`));
                        for (const reason of e.cnsa1.reasons) {
                            console.log(chalk.red(`    - ${reason}`));
                        }
                        if (!strict && !e.inUse && !usageScanIncomplete) {
                            console.log(chalk.gray(`    (not currently in use — won't fail the command unless --strict is passed)`));
                        }
                    }
                    // 'unknown' keys are omitted here; they're called out together
                    // in the "Compliance Unverifiable" section of the summary below.
                }

                if (suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') {
                    if (e.cnsa2.status === 'compliant') {
                        console.log(chalk.green(`  ✓ CNSA 2.0 compliant`));
                    } else if (e.cnsa2.status === 'non_compliant') {
                        console.log(chalk.yellow(`  ⚠ CNSA 2.0 non-compliant`));
                        for (const reason of e.cnsa2.reasons) {
                            console.log(chalk.yellow(`    - ${reason}`));
                        }
                    }
                    // 'unknown' keys are omitted here; see note above.
                }
            }

            console.log(chalk.blue('\n=== Signing Key CNSA Compliance Summary ===\n'));
            const cnsa1NonCompliantCount = evaluations.filter(e => e.cnsa1.status === 'non_compliant').length;
            const cnsa1InUseFailCount = evaluations.filter(e => e.cnsa1.status === 'non_compliant' && e.inUse).length;
            const cnsa1UnknownCount = evaluations.filter(e => e.cnsa1.status === 'unknown').length;
            const cnsa2NonCompliantCount = evaluations.filter(e => e.cnsa2.status === 'non_compliant').length;
            const cnsa2UnknownCount = evaluations.filter(e => e.cnsa2.status === 'unknown').length;
            const unusedCount = evaluations.filter(e => !e.inUse).length;

            if (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') {
                if (cnsa1NonCompliantCount === 0) {
                    console.log(cnsa1UnknownCount === 0
                        ? chalk.green(`✓ CNSA 1.0: All ${evaluations.length} key(s) compliant`)
                        : chalk.green(`✓ CNSA 1.0: ${evaluations.length - cnsa1UnknownCount}/${evaluations.length} key(s) confirmed compliant (${cnsa1UnknownCount} unverifiable — see note below)`));
                } else {
                    console.log(chalk.red(`✗ CNSA 1.0: ${cnsa1NonCompliantCount}/${evaluations.length} key(s) non-compliant`));
                }

                if (!strict && !usageScanIncomplete && cnsa1NonCompliantCount > 0 && cnsa1InUseFailCount < cnsa1NonCompliantCount) {
                    console.log(chalk.gray(`  (${cnsa1NonCompliantCount - cnsa1InUseFailCount} of those are unused and won't fail the command; pass --strict to include them)`));
                }
            }
            if (suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') {
                if (cnsa2NonCompliantCount === 0) {
                    console.log(cnsa2UnknownCount === 0
                        ? chalk.green(`✓ CNSA 2.0: All ${evaluations.length} key(s) compliant`)
                        : chalk.green(`✓ CNSA 2.0: ${evaluations.length - cnsa2UnknownCount}/${evaluations.length} key(s) confirmed compliant (${cnsa2UnknownCount} unverifiable — see note below)`));
                } else {
                    console.log(chalk.yellow(`⚠ CNSA 2.0: ${cnsa2NonCompliantCount}/${evaluations.length} key(s) non-compliant (post-quantum migration not yet complete)`));
                }
            }
            console.log(chalk.cyan(`ℹ Usage: ${evaluations.length - unusedCount}/${evaluations.length} key(s) actively referenced by a tenant, application, identity provider, webhook, or entity type`));

            const unverifiableKeys = computeUnverifiableKeys(evaluations, suiteFilter);

            if (unverifiableKeys.length > 0) {
                console.log(chalk.yellow(`\n? Compliance unverifiable for ${unverifiableKeys.length} key(s): FusionAuth doesn't report a length for HMAC secrets or for some RSA/EC keys, so these can't be confirmed compliant or non-compliant. Review manually:`));
                for (const {key, suites} of unverifiableKeys) {
                    console.log(chalk.yellow(`  - "${key.name}" (${key.id}): ${key.algorithm} — ${suites.join(', ')}`));
                }
                if (!quiet) {
                    console.log(chalk.gray(`  Guidance: regenerate each with an explicit, known-length secret/modulus (HMAC: at least ${CNSA_MIN_HMAC_KEY_BITS} bits; RSA: at least ${CNSA1_MIN_RSA_MODULUS_BITS} bits), or confirm the existing length against your own records.`));
                }
            }

            if (usageScanIncomplete) {
                console.log(chalk.yellow('\n⚠ Usage scan incomplete: one or more lookups (tenants, applications, identity providers, webhooks, or entity types) did not complete successfully — this could be a permissions issue, a server error, or a network problem.'));
                console.log(chalk.yellow('  Keys shown as "not referenced" may actually be in use — treat those results with caution. All CNSA 1.0 non-compliant keys are treated as blocking until the scan succeeds.'));
            }

            if (!quiet) {
                console.log(chalk.blue('\nFor more information, see the NSA advisory "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956).'));
            }
        }

        if (hasBlockingFailures) {
            // By default, only CNSA 1.0 failures on keys that are actually in use
            // (referenced by a tenant, application, identity provider, webhook, or
            // entity type) are treated as a hard failure exit code. An unused
            // non-compliant key poses no real risk since it isn't signing anything.
            // CNSA 2.0 non-compliance is never a hard failure, since FusionAuth
            // doesn't yet issue post-quantum (ML-DSA) keys. Pass --strict to fail
            // on every CNSA 1.0 non-compliant key regardless of usage. If the usage
            // scan itself was incomplete, every CNSA 1.0 non-compliant key is
            // treated as blocking too, since "not in use" can't be trusted.
            //
            // Set exitCode rather than calling process.exit(1) directly: stdout
            // writes to a pipe are asynchronous on POSIX, so forcing an immediate
            // exit here could truncate a large --json report before it fully
            // drains, leaving consumers like `jq` with invalid JSON. Setting
            // exitCode lets Node finish flushing output and exit on its own.
            process.exitCode = 1;
        }

    } catch (e: unknown) {
        errorAndExit('Signing key CNSA compliance check error:', e);
    }
}

// -- Command -----------------------------------------------------------------

// noinspection JSUnusedGlobalSymbols
export const checkSigningKeys = new Command('check:signing-keys')
    .description('Checks all FusionAuth signing keys against NSA CNSA 1.0/2.0 post-quantum guidance')
    .addOption(apiKeyOption)
    .addOption(hostOption)
    .addOption(suiteOption)
    .addOption(jsonOption)
    .addOption(strictOption)
    .addOption(quietOption)
    .action(action);
