import {Command, Option} from "@commander-js/extra-typings";
import {randomUUID} from "node:crypto";
import {FusionAuthClient, Key} from '@fusionauth/typescript-client';
import chalk from "chalk";
import {errorAndExit, logEvent} from '../utils.js';
import {apiKeyOption, hostOption} from "../options.js";

// -- Options -------------------------------------------------------------

const targetOption = new Option('--target <target>', 'Whether --id refers to a tenant or an application')
    .choices(['tenant', 'application'])
    .makeOptionMandatory();

const accessTokenOnlyOption = new Option('--access-token-only', 'Only rotate the access token signing key').default(false);
const idTokenOnlyOption = new Option('--id-token-only', 'Only rotate the id token signing key').default(false);

// -- Helpers ---------------------------------------------------------------

function dedupe(ids: Array<string | undefined>): string[] {
    return Array.from(new Set(ids.filter((id): id is string => !!id)));
}

export interface RotateSigningKeyResult {
    success: boolean;
    error?: string;
    rawError?: unknown;
    oldKey?: Key;
    newKey?: Key;
    rotatedAccessToken?: boolean;
    rotatedIdToken?: boolean;
    jwtConfiguration?: Record<string, unknown>;
}

/**
 * Rotates the signing key used for access and/or id tokens on a tenant or
 * application. Per FusionAuth's documented rotation process
 * (https://fusionauth.io/docs/security/tokens-and-keys/signing-key-rotation):
 *
 *   1. A new key is generated (or an existing --new-key-id is reused).
 *   2. The entity's signing key (accessTokenKeyId and/or idTokenKeyId) is
 *      switched to the new key.
 *   3. The old key is added to the corresponding verification key id list
 *      (accessTokenVerificationKeyIds / idTokenVerificationKeyIds) so tokens
 *      already signed with it keep validating until they expire.
 *
 * The old key is never deleted by this command — see signing-key:prune for
 * that, run once the old key's tokens have all expired.
 */
export async function executeRotateSigningKey(options: {
    key: string;
    host: string;
    target: 'tenant' | 'application';
    id: string;
    oldKeyId: string;
    newKeyId?: string;
    name?: string;
    algorithm?: string;
    length?: number;
    accessTokenOnly?: boolean;
    idTokenOnly?: boolean;
}): Promise<RotateSigningKeyResult> {
    const {
        key: apiKey,
        host,
        target,
        id,
        oldKeyId,
        newKeyId,
        name,
        algorithm,
        length,
        accessTokenOnly = false,
        idTokenOnly = false,
    } = options;

    if (accessTokenOnly && idTokenOnly) {
        return {success: false, error: '--access-token-only and --id-token-only cannot both be passed; omit both to rotate both.'};
    }

    const rotateAccessToken = !idTokenOnly;
    const rotateIdToken = !accessTokenOnly;

    const client = new FusionAuthClient(apiKey, host);

    // The generated client throws the ClientResponse itself (not an Error) for any
    // non-2xx response, rather than resolving with wasSuccessful() === false — so
    // each call that can plausibly 404 is wrapped individually to turn that into a
    // clear message, instead of falling through to the generic catch-all below.
    const notFound = (e: unknown): boolean => {
        return typeof e === 'object' && e !== null && 'statusCode' in e && (e as {statusCode?: number}).statusCode === 404;
    };

    try {
        let oldKeyResponse;
        try {
            oldKeyResponse = await client.retrieveKey(oldKeyId);
        } catch (e: unknown) {
            if (notFound(e)) {
                return {success: false, error: `Old key ${oldKeyId} does not exist.`, rawError: e};
            }
            throw e;
        }
        if (!oldKeyResponse.wasSuccessful() || !oldKeyResponse.response.key) {
            return {success: false, error: `Old key ${oldKeyId} does not exist.`, rawError: oldKeyResponse};
        }
        const oldKey = oldKeyResponse.response.key;

        let newKey: Key;
        if (newKeyId) {
            let newKeyResponse;
            try {
                newKeyResponse = await client.retrieveKey(newKeyId);
            } catch (e: unknown) {
                if (notFound(e)) {
                    return {success: false, error: `New key ${newKeyId} does not exist.`, rawError: e};
                }
                throw e;
            }
            if (!newKeyResponse.wasSuccessful() || !newKeyResponse.response.key) {
                return {success: false, error: `New key ${newKeyId} does not exist.`, rawError: newKeyResponse};
            }
            newKey = newKeyResponse.response.key;
        } else {
            const generateResponse = await client.generateKey(randomUUID(), {
                key: {
                    name: name ?? `${oldKey.name ?? 'Signing Key'} (rotated ${new Date().toISOString().slice(0, 10)})`,
                    algorithm: (algorithm ?? oldKey.algorithm) as Key['algorithm'],
                    length: length ?? oldKey.length,
                },
            });
            if (!generateResponse.wasSuccessful() || !generateResponse.response.key) {
                return {success: false, error: 'Failed to generate new signing key.', rawError: generateResponse};
            }
            newKey = generateResponse.response.key;
        }

        let entityResponse: any;
        try {
            entityResponse = target === 'tenant' ? await client.retrieveTenant(id) : await client.retrieveApplication(id);
        } catch (e: unknown) {
            if (notFound(e)) {
                return {success: false, error: `${target === 'tenant' ? 'Tenant' : 'Application'} ${id} does not exist.`, rawError: e};
            }
            throw e;
        }
        if (!entityResponse.wasSuccessful() || !entityResponse.response[target]) {
            return {success: false, error: `${target === 'tenant' ? 'Tenant' : 'Application'} ${id} does not exist.`, rawError: entityResponse};
        }
        const entity = entityResponse.response[target];
        const existingJwtConfiguration = entity.jwtConfiguration ?? {};

        const jwtConfiguration: Record<string, unknown> = {};

        if (rotateAccessToken) {
            jwtConfiguration.accessTokenKeyId = newKey.id;
            jwtConfiguration.accessTokenVerificationKeyIds = dedupe([
                ...(existingJwtConfiguration.accessTokenVerificationKeyIds ?? []),
                oldKeyId,
            ]);
        }
        if (rotateIdToken) {
            jwtConfiguration.idTokenKeyId = newKey.id;
            jwtConfiguration.idTokenVerificationKeyIds = dedupe([
                ...(existingJwtConfiguration.idTokenVerificationKeyIds ?? []),
                oldKeyId,
            ]);
        }

        const patchBody = {[target]: {jwtConfiguration}};
        const patchResponse: any = target === 'tenant'
            ? await client.patchTenant(id, patchBody as any)
            : await client.patchApplication(id, patchBody as any);

        if (!patchResponse.wasSuccessful()) {
            return {success: false, error: `Failed to update ${target} ${id} with the new signing key.`, rawError: patchResponse};
        }

        return {
            success: true,
            oldKey,
            newKey,
            rotatedAccessToken: rotateAccessToken,
            rotatedIdToken: rotateIdToken,
            jwtConfiguration,
        };
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return {success: false, error: `Signing key rotation error: ${message}`, rawError: e};
    }
}

// -- Main Action -------------------------------------------------------------

const action = async function (options: {
    key: string;
    host: string;
    target: 'tenant' | 'application';
    id: string;
    oldKeyId: string;
    newKeyId?: string;
    name?: string;
    algorithm?: string;
    length?: string;
    accessTokenOnly?: boolean;
    idTokenOnly?: boolean;
}) {
    logEvent('cli command signing-key:rotate');

    const result = await executeRotateSigningKey({
        ...options,
        length: options.length ? Number(options.length) : undefined,
    });

    if (!result.success) {
        errorAndExit(result.error ?? 'Failed to rotate signing key.', result.rawError);
        return;
    }

    console.log(chalk.green(`Generated/selected new key "${result.newKey?.name}" (${result.newKey?.id}).`));
    const rotated = [
        result.rotatedAccessToken ? 'access token' : null,
        result.rotatedIdToken ? 'id token' : null,
    ].filter(Boolean).join(' and ');
    console.log(chalk.green(`Updated ${options.target} ${options.id} to sign ${rotated} with the new key.`));
    console.log(chalk.green(`Added old key "${result.oldKey?.name}" (${result.oldKey?.id}) as a verification key so existing tokens keep validating until they expire.`));
    console.log(chalk.yellow(`\nThe old key is still referenced for verification — do not delete it until every token it signed has expired. Run "signing-key:prune" afterward to clean up unused keys.`));
};

// -- Command -----------------------------------------------------------------

// noinspection JSUnusedGlobalSymbols
export const signingKeyRotate = new Command('signing-key:rotate')
    .description('Rotates the access and/or id token signing key for a tenant or application, keeping the old key as a verification key so existing tokens stay valid until they expire')
    .addOption(apiKeyOption)
    .addOption(hostOption)
    .addOption(targetOption)
    .requiredOption('--id <id>', 'The id of the tenant or application whose signing key is being rotated')
    .requiredOption('--old-key-id <keyId>', 'The id of the current signing key being rotated out')
    .option('--new-key-id <keyId>', 'The id of an existing key to rotate in; if omitted, a new key is generated')
    .option('--name <name>', 'Name for the generated key (only used when --new-key-id is omitted)')
    .option('--algorithm <algorithm>', 'Algorithm for the generated key, e.g. RS256, ES384, HS512 (defaults to the old key\'s algorithm; only used when --new-key-id is omitted)')
    .option('--length <length>', 'Length in bits for the generated key (defaults to the old key\'s length; only used when --new-key-id is omitted)')
    .addOption(accessTokenOnlyOption)
    .addOption(idTokenOnlyOption)
    .action(action);
