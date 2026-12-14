import {Command, Option} from "@commander-js/extra-typings";
import {FusionAuthClient} from '@fusionauth/typescript-client';
import chalk from "chalk";
import {confirmOrExit, errorAndExit, logEvent} from '../utils.js';
import {apiKeyOption, hostOption} from "../options.js";
import {buildKeyUsageIndex, isNonSigningSecret, isOpenIdConnectShadowKey, KeyUsage} from './check-signing-keys.js';

const yesOption = new Option('--yes', 'Skip the confirmation prompt').default(false);
const jsonOption = new Option('--json', 'Output results as JSON').default(false);

export interface PruneCandidateKey {
    id: string;
    name: string;
    algorithm: string;
}

export interface FindUnusedSigningKeysResult {
    success: boolean;
    error?: string;
    rawError?: unknown;
    candidates?: PruneCandidateKey[];
    usageScanIncomplete?: boolean;
}

/**
 * Finds signing keys that aren't referenced by any tenant, application,
 * identity provider, webhook, or entity type — reusing the same usage-scan
 * logic as check:signing-keys. FusionAuth-managed OpenID Connect shadow keys
 * and generic (non-signing) Secret entries are excluded, same as there,
 * since they either can't be deleted this way or aren't signing keys.
 */
export async function findUnusedSigningKeys(options: {
    key: string;
    host: string;
}): Promise<FindUnusedSigningKeysResult> {
    const {key: apiKey, host} = options;
    const client = new FusionAuthClient(apiKey, host);

    try {
        let keysResponse;
        try {
            keysResponse = await client.retrieveKeys();
        } catch (e: unknown) {
            return {success: false, error: 'Failed to retrieve keys.', rawError: e};
        }
        if (!keysResponse.wasSuccessful() || !keysResponse.response.keys) {
            return {success: false, error: 'Failed to retrieve keys.', rawError: keysResponse};
        }

        const [tenantsResult, applicationsResult, identityProvidersResult, webhooksResult, entityTypesResult] =
            await Promise.allSettled([
                client.retrieveTenants(),
                client.retrieveApplications(),
                client.retrieveIdentityProviders(),
                client.retrieveWebhooks(),
                client.retrieveEntityTypes(),
            ]);

        const sources: Array<{entityType: KeyUsage['entityType']; id: string; name: string; data: unknown}> = [];
        let usageScanIncomplete = false;

        const addSources = (
            result: PromiseSettledResult<any>,
            entityType: KeyUsage['entityType'],
            getItems: (response: any) => Array<{id?: string; name?: string; description?: string}> | undefined
        ) => {
            if (result.status !== 'fulfilled' || !result.value.wasSuccessful()) {
                usageScanIncomplete = true;
                return;
            }
            const items = getItems(result.value.response) || [];
            for (const item of items) {
                sources.push({entityType, id: item.id || 'unknown', name: item.name || item.description || 'Unnamed', data: item});
            }
        };

        addSources(tenantsResult, 'tenant', r => r.tenants);
        addSources(applicationsResult, 'application', r => r.applications);
        addSources(identityProvidersResult, 'identityProvider', r => r.identityProviders);
        addSources(webhooksResult, 'webhook', r => r.webhooks);
        addSources(entityTypesResult, 'entityType', r => r.entityTypes);

        const usageIndex = buildKeyUsageIndex(sources);

        const candidates = keysResponse.response.keys
            .filter(k => !isOpenIdConnectShadowKey(k) && !isNonSigningSecret(k))
            .filter(k => !k.id || (usageIndex.get(k.id)?.length ?? 0) === 0)
            .map(k => ({id: k.id || 'unknown', name: k.name || 'Unnamed Key', algorithm: k.algorithm ?? 'None'}));

        return {success: true, candidates, usageScanIncomplete};
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return {success: false, error: `Failed to scan for unused keys: ${message}`, rawError: e};
    }
}

const action = async function (options: {
    key: string;
    host: string;
    yes?: boolean;
    json?: boolean;
}) {
    logEvent('cli command signing-key:prune');
    const {host, json = false, yes = false} = options;

    try {
        const result = await findUnusedSigningKeys(options);
        if (!result.success || !result.candidates) {
            errorAndExit(result.error ?? 'Failed to scan for unused keys.', result.rawError);
            return;
        }

        const {candidates, usageScanIncomplete} = result;

        if (usageScanIncomplete) {
            errorAndExit('Usage scan incomplete: one or more lookups (tenants, applications, identity providers, webhooks, or entity types) did not complete successfully. Refusing to delete keys since "unused" cannot be confirmed.');
            return;
        }

        if (json) {
            console.log(JSON.stringify({host, candidates}, null, 2));
        } else if (candidates.length === 0) {
            console.log(chalk.green('No unused signing keys found.'));
            return;
        } else {
            console.log(chalk.yellow(`Found ${candidates.length} unused signing key(s) on ${host}:`));
            for (const candidate of candidates) {
                console.log(chalk.yellow(`  - "${candidate.name}" (${candidate.id}), algorithm ${candidate.algorithm}`));
            }
        }

        if (candidates.length === 0) {
            return;
        }

        await confirmOrExit(`This will permanently delete ${candidates.length} unused signing key(s) listed above.`, yes);

        const client = new FusionAuthClient(options.key, host);
        let deleted = 0;
        for (const candidate of candidates) {
            const deleteResponse = await client.deleteKey(candidate.id);
            if (deleteResponse.wasSuccessful()) {
                deleted++;
                console.log(chalk.green(`Deleted "${candidate.name}" (${candidate.id})`));
            } else {
                console.log(chalk.red(`Failed to delete "${candidate.name}" (${candidate.id})`));
            }
        }
        console.log(chalk.green(`\nDeleted ${deleted}/${candidates.length} unused signing key(s).`));
    } catch (e: unknown) {
        errorAndExit('Signing key prune error:', e);
    }
};

// noinspection JSUnusedGlobalSymbols
export const signingKeyPrune = new Command('signing-key:prune')
    .description('Finds and deletes signing keys that are not referenced by any tenant, application, identity provider, webhook, or entity type')
    .addOption(apiKeyOption)
    .addOption(hostOption)
    .addOption(yesOption)
    .addOption(jsonOption)
    .action(action);
