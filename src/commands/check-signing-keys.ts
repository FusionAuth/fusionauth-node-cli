import {Command, Option} from "@commander-js/extra-typings";
import {FusionAuthClient, Key, KeyAlgorithm} from '@fusionauth/typescript-client';
import chalk from "chalk";
import {errorAndExit, logEvent} from '../utils.js';
import {apiKeyOption, hostOption} from "../options.js";

// -- Types ---------------------------------------------------------------

/** Which CNSA suite(s) a key is being evaluated against. */
export type CnsaSuite = 'CNSA 1.0' | 'CNSA 2.0';

export interface SuiteEvaluation {
    suite: CnsaSuite;
    compliant: boolean;
    /** Human-readable reasons the key failed. Empty when compliant. */
    reasons: string[];
}

export interface KeyEvaluation {
    key: Key;
    name: string;
    id: string;
    algorithm: string;
    length: number | null;
    cnsa1: SuiteEvaluation;
    cnsa2: SuiteEvaluation;
}

interface JsonOutput {
    compliant: boolean;
    keysChecked: number;
    suite: CnsaSuite | 'both';
    source: string;
    keys: Array<{
        id: string;
        name: string;
        algorithm: string;
        length: number | null;
        cnsa1: SuiteEvaluation;
        cnsa2: SuiteEvaluation;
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

// -- Reference ---------------------------------------------------------------

/**
 * Reference: NSA "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956, December 2026),
 * Appendix: CNSA 2.0 and CNSA 1.0 Algorithms (CSA_Immediate_Actions_Push_Toward_PQC.PDF).
 */
export const NSA_GUIDANCE_REFERENCE = 'NSA PP-26-4956, "Immediate Actions to Push Toward Post-Quantum" (December 2026)';

const CNSA1_MIN_RSA_MODULUS_BITS = 3072;
/** Elliptic curve sizes (in bits) approved for ECDSA under CNSA 1.0: P-384 and P-521. */
const CNSA1_APPROVED_EC_LENGTHS = [384, 521];
/**
 * Minimum HMAC key length (in bits) required to match the CNSA symmetric-key bar
 * (AES-256). HMAC is a symmetric primitive — it is not vulnerable to Shor's
 * algorithm (which breaks RSA/ECDSA via factoring/discrete log), only to Grover's
 * algorithm, which gives at most a quadratic speedup. A 256-bit HMAC key retains
 * ~128-bit security against a quantum adversary, matching AES-256's post-quantum
 * security margin.
 */
const CNSA_MIN_HMAC_KEY_BITS = 256;

// -- Evaluation --------------------------------------------------------------

/**
 * Evaluates a single FusionAuth signing key against CNSA 1.0.
 *
 * CNSA 1.0 (Table II) approves:
 *  - ECDSA using Curve P-384 (or, per the advisory's inventory guidance, P-521)
 *  - RSA with a minimum 3072-bit modulus
 *  - HMAC, as a symmetric algorithm, is not vulnerable to Shor's algorithm and is
 *    treated as compliant when it uses an approved hash (SHA-384 or SHA-512 —
 *    CNSA's minimum hash size) and a key of at least 256 bits (CNSA's symmetric
 *    key minimum). HMAC-SHA256 (HS256) fails: not because HMAC itself is weak,
 *    but because SHA-256 falls below CNSA 1.0's SHA-384 minimum hash size.
 * It does not approve EdDSA or elliptic curves other than P-384/P-521.
 */
export function evaluateCnsa1(algorithm: string | undefined, length: number | null | undefined): SuiteEvaluation {
    const reasons: string[] = [];

    switch (algorithm) {
        case KeyAlgorithm.ES256:
            reasons.push('ECDSA with curve P-256 (ES256) is not approved; CNSA 1.0 requires Curve P-384 (or P-521).');
            break;
        case KeyAlgorithm.ES384:
            if (length != null && length !== 384) {
                reasons.push(`ECDSA key length is ${length} bits; expected 384 bits (Curve P-384) for ES384.`);
            }
            break;
        case KeyAlgorithm.ES512:
            if (length != null && !CNSA1_APPROVED_EC_LENGTHS.includes(length)) {
                reasons.push(`ECDSA key length is ${length} bits; expected 521 bits (Curve P-521) for ES512.`);
            }
            break;
        case KeyAlgorithm.RS256:
        case KeyAlgorithm.RS384:
        case KeyAlgorithm.RS512:
            if (length == null) {
                reasons.push('RSA key modulus length is unknown; unable to confirm it meets the 3072-bit minimum.');
            } else if (length < CNSA1_MIN_RSA_MODULUS_BITS) {
                reasons.push(`RSA modulus is ${length} bits; CNSA 1.0 requires a minimum of ${CNSA1_MIN_RSA_MODULUS_BITS} bits.`);
            }
            break;
        case KeyAlgorithm.HS256:
            reasons.push('HMAC-SHA256 uses SHA-256, which is below CNSA 1.0\'s SHA-384 minimum hash size; use HS384 or HS512 instead.');
            break;
        case KeyAlgorithm.HS384:
        case KeyAlgorithm.HS512:
            if (length == null) {
                reasons.push(`HMAC key length is unknown; unable to confirm it meets the ${CNSA_MIN_HMAC_KEY_BITS}-bit minimum.`);
            } else if (length < CNSA_MIN_HMAC_KEY_BITS) {
                reasons.push(`HMAC key is ${length} bits; CNSA requires a minimum of ${CNSA_MIN_HMAC_KEY_BITS} bits (matching the AES-256 symmetric-key bar).`);
            }
            break;
        case KeyAlgorithm.Ed25519:
            reasons.push('EdDSA (Ed25519) is explicitly called out as not approved under CNSA 1.0 or CNSA 2.0.');
            break;
        case KeyAlgorithm.None:
        case undefined:
            reasons.push('Key has no recognized signing algorithm.');
            break;
        default:
            reasons.push(`Algorithm "${algorithm}" is not recognized against the CNSA 1.0 approved algorithm list.`);
    }

    return {
        suite: 'CNSA 1.0',
        compliant: reasons.length === 0,
        reasons,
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
 * compliant; HS256 is not, since SHA-256 is below the CNSA hash minimum.
 */
export function evaluateCnsa2(algorithm: string | undefined, length: number | null | undefined): SuiteEvaluation {
    switch (algorithm) {
        case KeyAlgorithm.HS256:
            return {
                suite: 'CNSA 2.0',
                compliant: false,
                reasons: ['HMAC-SHA256 uses SHA-256, which is below CNSA 2.0\'s SHA-384 minimum hash size; use HS384 or HS512 instead.'],
            };
        case KeyAlgorithm.HS384:
        case KeyAlgorithm.HS512: {
            const reasons: string[] = [];
            if (length == null) {
                reasons.push(`HMAC key length is unknown; unable to confirm it meets the ${CNSA_MIN_HMAC_KEY_BITS}-bit minimum.`);
            } else if (length < CNSA_MIN_HMAC_KEY_BITS) {
                reasons.push(`HMAC key is ${length} bits; CNSA requires a minimum of ${CNSA_MIN_HMAC_KEY_BITS} bits (matching the AES-256 symmetric-key bar).`);
            }
            return {
                suite: 'CNSA 2.0',
                compliant: reasons.length === 0,
                reasons,
            };
        }
        default:
            return {
                suite: 'CNSA 2.0',
                compliant: false,
                reasons: [`Algorithm "${algorithm ?? 'none'}" is not a post-quantum algorithm; CNSA 2.0 requires ML-DSA-87 for asymmetric digital signatures.`],
            };
    }
}

export function evaluateKey(key: Key): KeyEvaluation {
    const algorithm = key.algorithm ?? 'None';
    const length = key.length ?? null;

    return {
        key,
        name: key.name || 'Unnamed Key',
        id: key.id || 'unknown',
        algorithm,
        length,
        cnsa1: evaluateCnsa1(algorithm, length),
        cnsa2: evaluateCnsa2(algorithm, length),
    };
}

// -- Suite filter helper -------------------------------------------------------

export function resolveSuiteFilter(suite?: string): CnsaSuite | 'both' {
    return suite === '1.0' ? 'CNSA 1.0' : suite === '2.0' ? 'CNSA 2.0' : 'both';
}

export function isRelevantlyCompliant(evalResult: KeyEvaluation, suiteFilter: CnsaSuite | 'both'): boolean {
    if (suiteFilter === 'CNSA 1.0') return evalResult.cnsa1.compliant;
    if (suiteFilter === 'CNSA 2.0') return evalResult.cnsa2.compliant;
    return evalResult.cnsa1.compliant && evalResult.cnsa2.compliant;
}

export interface CheckSigningKeysResult {
    success: boolean;
    error?: string;
    evaluations?: KeyEvaluation[];
    suiteFilter?: CnsaSuite | 'both';
    allCompliant?: boolean;
}

/**
 * Retrieves every signing key from a FusionAuth instance and evaluates each one
 * against CNSA 1.0/2.0. Pure data retrieval + evaluation, with no console output
 * or process.exit, so it can be exercised directly in tests.
 */
export async function executeCheckSigningKeys(options: {
    key: string;
    host: string;
    suite?: string;
}): Promise<CheckSigningKeysResult> {
    const {key: apiKey, host, suite} = options;
    const suiteFilter = resolveSuiteFilter(suite);

    const client = new FusionAuthClient(apiKey, host);

    try {
        const keysResponse = await client.retrieveKeys();

        if (!keysResponse.wasSuccessful() || !keysResponse.response.keys) {
            return {success: false, error: 'Failed to retrieve keys.'};
        }

        const evaluations = keysResponse.response.keys.map(evaluateKey);
        const allCompliant = evaluations.every(e => isRelevantlyCompliant(e, suiteFilter));

        return {success: true, evaluations, suiteFilter, allCompliant};
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return {success: false, error: `Failed to retrieve keys: ${message}`};
    }
}

// -- Main Action -------------------------------------------------------------

const action = async function (options: {
    key: string;
    host: string;
    suite?: string;
    json?: boolean;
}) {
    logEvent('cli command check:signing-keys')
    const {host, json} = options;
    const jsonOutput = json ?? false;

    if (!jsonOutput) {
        console.log(chalk.blue(`Checking signing keys on ${host} against NSA CNSA guidance...`));
        console.log(chalk.blue(`Reference: NSA "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956)\n`));
    }

    try {
        const result = await executeCheckSigningKeys(options);
        if (!result.success || !result.evaluations || !result.suiteFilter) {
            errorAndExit(result.error ?? 'Failed to retrieve keys.');
            return;
        }

        const {evaluations, suiteFilter, allCompliant = false} = result;

        if (jsonOutput) {
            const output: JsonOutput = {
                compliant: allCompliant,
                keysChecked: evaluations.length,
                suite: suiteFilter,
                source: 'NSA Immediate Actions to Push Toward Post-Quantum (PP-26-4956, December 2026)',
                keys: evaluations.map(e => ({
                    id: e.id,
                    name: e.name,
                    algorithm: e.algorithm,
                    length: e.length,
                    cnsa1: e.cnsa1,
                    cnsa2: e.cnsa2,
                })),
            };
            console.log(JSON.stringify(output, null, 2));
        } else {
            if (evaluations.length === 0) {
                console.log(chalk.yellow('No signing keys found.'));
            }

            for (const e of evaluations) {
                console.log(chalk.cyan(`\nKey: "${e.name}" (${e.id})`));
                console.log(chalk.cyan(`  Algorithm: ${e.algorithm}${e.length != null ? `, Length: ${e.length} bits` : ''}`));

                if (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') {
                    if (e.cnsa1.compliant) {
                        console.log(chalk.green(`  ✓ CNSA 1.0 compliant`));
                    } else {
                        console.log(chalk.red(`  ✗ CNSA 1.0 non-compliant`));
                        for (const reason of e.cnsa1.reasons) {
                            console.log(chalk.red(`    - ${reason}`));
                        }
                    }
                }

                if (suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') {
                    if (e.cnsa2.compliant) {
                        console.log(chalk.green(`  ✓ CNSA 2.0 compliant`));
                    } else {
                        console.log(chalk.yellow(`  ⚠ CNSA 2.0 non-compliant`));
                        for (const reason of e.cnsa2.reasons) {
                            console.log(chalk.yellow(`    - ${reason}`));
                        }
                    }
                }
            }

            console.log(chalk.blue('\n=== Signing Key CNSA Compliance Summary ===\n'));
            const cnsa1FailCount = evaluations.filter(e => !e.cnsa1.compliant).length;
            const cnsa2FailCount = evaluations.filter(e => !e.cnsa2.compliant).length;

            if (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both') {
                console.log(cnsa1FailCount === 0
                    ? chalk.green(`✓ CNSA 1.0: All ${evaluations.length} key(s) compliant`)
                    : chalk.red(`✗ CNSA 1.0: ${cnsa1FailCount}/${evaluations.length} key(s) non-compliant`));
            }
            if (suiteFilter === 'CNSA 2.0' || suiteFilter === 'both') {
                console.log(cnsa2FailCount === 0
                    ? chalk.green(`✓ CNSA 2.0: All ${evaluations.length} key(s) compliant`)
                    : chalk.yellow(`⚠ CNSA 2.0: ${cnsa2FailCount}/${evaluations.length} key(s) non-compliant (post-quantum migration not yet complete)`));
            }

            console.log(chalk.blue('\nFor more information, see the NSA advisory "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956).'));
        }

        if (!allCompliant && (suiteFilter === 'CNSA 1.0' || suiteFilter === 'both')) {
            // Only CNSA 1.0 failures are treated as a hard failure exit code — CNSA 2.0
            // non-compliance is expected for virtually all deployments today, since
            // FusionAuth does not yet issue post-quantum (ML-DSA) keys.
            const cnsa1Failures = evaluations.some(e => !e.cnsa1.compliant);
            if (cnsa1Failures) {
                process.exit(1);
            }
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
    .action(action);
