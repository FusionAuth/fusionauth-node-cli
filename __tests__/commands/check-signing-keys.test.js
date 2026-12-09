import { describe, test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import nock from 'nock'
import {
  evaluateCnsa1,
  evaluateCnsa2,
  evaluateKey,
  executeCheckSigningKeys,
  resolveSuiteFilter,
  isRelevantlyCompliant,
  isBlockingFailure,
  shouldShowInQuietMode,
  computeUnverifiableKeys,
  buildKeyUsageIndex,
  isOpenIdConnectShadowKey,
  isNonSigningSecret,
} from '../../src/commands/check-signing-keys.js'

beforeEach(() => {
  process.env.NODE_ENV = 'test'
  nock.cleanAll()
})

afterEach(() => {
  assert(nock.isDone(), `Unused nock interceptors: ${JSON.stringify(nock.pendingMocks())}`)
})

const FA_HOST = 'http://localhost:9011'
const API_KEY = 'test-api-key'

/** Mocks the usage-source lookups (tenants, applications, identity providers, webhooks, entity types) with empty results. */
function mockEmptyUsageSources() {
  nock(FA_HOST).get('/api/tenant').reply(200, { tenants: [] })
  nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
  nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
  nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
  nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })
}

describe('evaluateCnsa1()', () => {
  test('ES384 with 384-bit P-384 curve is compliant', () => {
    const result = evaluateCnsa1('ES384', 384)
    assert.equal(result.compliant, true)
    assert.deepEqual(result.reasons, [])
  })

  test('ES512 with 521-bit P-521 curve is compliant', () => {
    const result = evaluateCnsa1('ES512', 521)
    assert.equal(result.compliant, true)
  })

  test('ES512 at 384 bits is non-compliant (that length belongs to P-384/ES384, not P-521)', () => {
    const result = evaluateCnsa1('ES512', 384)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /521/)
  })

  test('ES256 (P-256) is never compliant', () => {
    const result = evaluateCnsa1('ES256', 256)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /P-384/)
  })

  test('RSA with modulus >= 3072 bits and SHA-384/512 is compliant', () => {
    assert.equal(evaluateCnsa1('RS384', 3072).compliant, true)
    assert.equal(evaluateCnsa1('RS512', 4096).compliant, true)
  })

  test('RS256 is never compliant, regardless of modulus size (SHA-256 below CNSA hash minimum)', () => {
    const result = evaluateCnsa1('RS256', 4096)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /SHA-256/)
  })

  test('RSA with modulus < 3072 bits is non-compliant', () => {
    const result = evaluateCnsa1('RS384', 2048)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /3072/)
  })

  test('RSA with unknown length is status "unknown" with guidance, not a confirmed failure', () => {
    const result = evaluateCnsa1('RS384', null)
    assert.equal(result.compliant, false)
    assert.equal(result.status, 'unknown')
    assert.match(result.reasons[0], /unknown/)
    assert.match(result.guidance, /3072/)
  })

  test('ES384/ES512 with unknown length is status "unknown" with guidance, not a confirmed failure', () => {
    const es384 = evaluateCnsa1('ES384', null)
    assert.equal(es384.compliant, false)
    assert.equal(es384.status, 'unknown')
    assert.match(es384.reasons[0], /unknown/)
    assert.match(es384.guidance, /P-384/)

    const es512 = evaluateCnsa1('ES512', null)
    assert.equal(es512.compliant, false)
    assert.equal(es512.status, 'unknown')
    assert.match(es512.reasons[0], /unknown/)
    assert.match(es512.guidance, /P-521/)
  })

  test('HS384/HS512 with a key >= 256 bits are compliant (HMAC is symmetric, not vulnerable to Shor\'s algorithm)', () => {
    assert.equal(evaluateCnsa1('HS384', 384).compliant, true)
    assert.equal(evaluateCnsa1('HS512', 512).compliant, true)
    assert.equal(evaluateCnsa1('HS384', 256).compliant, true)
  })

  test('HS384/HS512 with a key < 256 bits are non-compliant', () => {
    const result = evaluateCnsa1('HS384', 128)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /256/)
  })

  test('HS384/HS512 with unknown key length are status "unknown" with guidance, not a confirmed failure', () => {
    const result = evaluateCnsa1('HS512', null)
    assert.equal(result.compliant, false)
    assert.equal(result.status, 'unknown')
    assert.match(result.reasons[0], /unknown/)
    assert.match(result.guidance, /256/)
  })

  test('HS256 is non-compliant regardless of key length (SHA-256 below CNSA hash minimum)', () => {
    const result = evaluateCnsa1('HS256', 256)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /SHA-256/)
  })

  test('Ed25519 is non-compliant', () => {
    const result = evaluateCnsa1('Ed25519', 256)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /EdDSA/)
  })

  test('None/undefined algorithm is non-compliant', () => {
    assert.equal(evaluateCnsa1('None', null).compliant, false)
    assert.equal(evaluateCnsa1(undefined, null).compliant, false)
  })
})

describe('evaluateCnsa2()', () => {
  test('asymmetric classical algorithms are non-compliant (no PQC support yet)', () => {
    for (const alg of ['ES384', 'ES512', 'RS256', 'Ed25519', 'None']) {
      const result = evaluateCnsa2(alg, 384)
      assert.equal(result.compliant, false)
      assert.match(result.reasons[0], /ML-DSA-87/)
    }
  })

  test('HS384/HS512 with a key >= 256 bits are compliant', () => {
    assert.equal(evaluateCnsa2('HS384', 384).compliant, true)
    assert.equal(evaluateCnsa2('HS512', 512).compliant, true)
  })

  test('HS256 is non-compliant', () => {
    const result = evaluateCnsa2('HS256', 256)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /SHA-256/)
  })

  test('HS384/HS512 with a key < 256 bits are non-compliant', () => {
    assert.equal(evaluateCnsa2('HS384', 128).compliant, false)
  })

  test('HS384/HS512 with unknown key length are status "unknown" with guidance, not a confirmed failure', () => {
    const result = evaluateCnsa2('HS384', null)
    assert.equal(result.compliant, false)
    assert.equal(result.status, 'unknown')
    assert.match(result.reasons[0], /unknown/)
    assert.match(result.guidance, /256/)
  })
})

describe('evaluateKey()', () => {
  test('evaluates a compliant CNSA 1.0 RSA key', () => {
    const evaluation = evaluateKey({ id: 'key-1', name: 'My RSA Key', algorithm: 'RS384', length: 4096 })
    assert.equal(evaluation.id, 'key-1')
    assert.equal(evaluation.name, 'My RSA Key')
    assert.equal(evaluation.cnsa1.compliant, true)
    assert.equal(evaluation.cnsa2.compliant, false)
  })

  test('falls back to defaults when fields are missing', () => {
    const evaluation = evaluateKey({})
    assert.equal(evaluation.name, 'Unnamed Key')
    assert.equal(evaluation.id, 'unknown')
    assert.equal(evaluation.algorithm, 'None')
    assert.equal(evaluation.length, null)
    assert.equal(evaluation.cnsa1.compliant, false)
  })
})

describe('resolveSuiteFilter() / isRelevantlyCompliant()', () => {
  test('resolves suite option values', () => {
    assert.equal(resolveSuiteFilter('1.0'), 'CNSA 1.0')
    assert.equal(resolveSuiteFilter('2.0'), 'CNSA 2.0')
    assert.equal(resolveSuiteFilter(undefined), 'both')
  })

  test('filters compliance by requested suite', () => {
    const evalResult = {
      cnsa1: { compliant: true, reasons: [] },
      cnsa2: { compliant: false, reasons: ['x'] },
    }
    assert.equal(isRelevantlyCompliant(evalResult, 'CNSA 1.0'), true)
    assert.equal(isRelevantlyCompliant(evalResult, 'CNSA 2.0'), false)
    assert.equal(isRelevantlyCompliant(evalResult, 'both'), false)
  })
})

describe('shouldShowInQuietMode()', () => {
  const compliantUnused = { cnsa1: { compliant: true, reasons: [] }, cnsa2: { compliant: true, reasons: [] }, inUse: false }
  const compliantInUse = { cnsa1: { compliant: true, reasons: [] }, cnsa2: { compliant: true, reasons: [] }, inUse: true }
  const nonCompliantUnused = { cnsa1: { compliant: false, reasons: ['x'] }, cnsa2: { compliant: false, reasons: ['y'] }, inUse: false }
  const nonCompliantInUse = { cnsa1: { compliant: false, reasons: ['x'] }, cnsa2: { compliant: false, reasons: ['y'] }, inUse: true }

  test('a compliant key is always hidden, in use or not, strict or not', () => {
    assert.equal(shouldShowInQuietMode(compliantUnused, 'both', false), false)
    assert.equal(shouldShowInQuietMode(compliantInUse, 'both', false), false)
    assert.equal(shouldShowInQuietMode(compliantInUse, 'both', true), false)
  })

  test('a non-compliant unused key is hidden by default', () => {
    assert.equal(shouldShowInQuietMode(nonCompliantUnused, 'both', false), false)
    assert.equal(shouldShowInQuietMode(nonCompliantUnused, 'CNSA 1.0', false), false)
  })

  test('a non-compliant unused key is shown when --strict is passed', () => {
    assert.equal(shouldShowInQuietMode(nonCompliantUnused, 'both', true), true)
  })

  test('a non-compliant in-use key is always shown, regardless of --strict', () => {
    assert.equal(shouldShowInQuietMode(nonCompliantInUse, 'both', false), true)
    assert.equal(shouldShowInQuietMode(nonCompliantInUse, 'both', true), true)
  })

  test('only the requested suite(s) determine non-compliance', () => {
    const cnsa1OnlyFailure = { cnsa1: { compliant: false, reasons: ['x'] }, cnsa2: { compliant: true, reasons: [] }, inUse: false }
    assert.equal(shouldShowInQuietMode(cnsa1OnlyFailure, 'CNSA 2.0', false), false)
    assert.equal(shouldShowInQuietMode(cnsa1OnlyFailure, 'CNSA 1.0', true), true)
  })

  test('a non-compliant unused key is shown when the usage scan was incomplete, even without --strict', () => {
    assert.equal(shouldShowInQuietMode(nonCompliantUnused, 'both', false, true), true)
  })
})

describe('computeUnverifiableKeys()', () => {
  test('includes a key whose CNSA 1.0 length is unknown, with the right suite(s) listed', () => {
    const evaluations = [
      evaluateKey({ id: 'key-1', name: 'Unknown HMAC', algorithm: 'HS384', type: 'HMAC' }),
    ]
    const result = computeUnverifiableKeys(evaluations, 'both')
    assert.equal(result.length, 1)
    assert.equal(result[0].key.id, 'key-1')
    assert.deepEqual(result[0].suites, ['CNSA 1.0', 'CNSA 2.0'])
  })

  test('excludes a key that is confirmed compliant or non-compliant (no unknown status)', () => {
    const evaluations = [
      evaluateKey({ id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096, type: 'RSA' }),
      evaluateKey({ id: 'key-2', name: 'Bad RSA', algorithm: 'RS256', length: 4096, type: 'RSA' }),
    ]
    assert.deepEqual(computeUnverifiableKeys(evaluations, 'both'), [])
  })

  test('only reports suites that are in scope for --suite', () => {
    const evaluations = [
      evaluateKey({ id: 'key-1', name: 'Unknown HMAC', algorithm: 'HS384', type: 'HMAC' }),
    ]
    assert.deepEqual(computeUnverifiableKeys(evaluations, 'CNSA 1.0')[0].suites, ['CNSA 1.0'])
    assert.deepEqual(computeUnverifiableKeys(evaluations, 'CNSA 2.0')[0].suites, ['CNSA 2.0'])
  })
})

describe('isBlockingFailure()', () => {
  const nonCompliantUnused = { cnsa1: { compliant: false, reasons: ['x'] }, cnsa2: { compliant: false, reasons: [] }, inUse: false }
  const nonCompliantInUse = { cnsa1: { compliant: false, reasons: ['x'] }, cnsa2: { compliant: false, reasons: [] }, inUse: true }
  const compliantInUse = { cnsa1: { compliant: true, reasons: [] }, cnsa2: { compliant: false, reasons: [] }, inUse: true }

  test('a non-compliant unused key does not block by default', () => {
    assert.equal(isBlockingFailure(nonCompliantUnused, 'CNSA 1.0', false), false)
    assert.equal(isBlockingFailure(nonCompliantUnused, 'both', false), false)
  })

  test('a non-compliant unused key blocks when --strict is passed', () => {
    assert.equal(isBlockingFailure(nonCompliantUnused, 'CNSA 1.0', true), true)
    assert.equal(isBlockingFailure(nonCompliantUnused, 'both', true), true)
  })

  test('a non-compliant in-use key always blocks', () => {
    assert.equal(isBlockingFailure(nonCompliantInUse, 'CNSA 1.0', false), true)
    assert.equal(isBlockingFailure(nonCompliantInUse, 'CNSA 1.0', true), true)
  })

  test('a compliant key never blocks', () => {
    assert.equal(isBlockingFailure(compliantInUse, 'CNSA 1.0', false), false)
    assert.equal(isBlockingFailure(compliantInUse, 'CNSA 1.0', true), false)
  })

  test('CNSA 2.0 never blocks, regardless of usage or strict', () => {
    assert.equal(isBlockingFailure(nonCompliantInUse, 'CNSA 2.0', false), false)
    assert.equal(isBlockingFailure(nonCompliantInUse, 'CNSA 2.0', true), false)
  })

  test('a non-compliant unused key blocks when the usage scan was incomplete, even without --strict', () => {
    assert.equal(isBlockingFailure(nonCompliantUnused, 'CNSA 1.0', false, true), true)
    assert.equal(isBlockingFailure(nonCompliantUnused, 'both', false, true), true)
  })

  test('an incomplete usage scan does not make CNSA 2.0 blocking', () => {
    assert.equal(isBlockingFailure(nonCompliantInUse, 'CNSA 2.0', false, true), false)
  })
})

describe('isOpenIdConnectShadowKey()', () => {
  test('matches the four exact FusionAuth-managed key names when typed as HMAC', () => {
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-256', type: 'HMAC' }), true)
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-384', type: 'HMAC' }), true)
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-512', type: 'HMAC' }), true)
    assert.equal(isOpenIdConnectShadowKey({ name: 'Tenant manager OpenID Connect compliant HMAC using SHA-256', type: 'HMAC' }), true)
  })

  test('does not match a name match without the HMAC type — e.g. an RSA/EC key with a coincidentally matching name', () => {
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-256', type: 'RSA' }), false)
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-384', type: 'EC' }), false)
  })

  test('does not match names that are merely similar — only the four exact names are excluded', () => {
    assert.equal(isOpenIdConnectShadowKey({ name: 'My OpenID Connect compliant HMAC using SHA-256', type: 'HMAC' }), false)
    assert.equal(isOpenIdConnectShadowKey({ name: 'OpenID Connect compliant HMAC using SHA-256 (backup)', type: 'HMAC' }), false)
    assert.equal(isOpenIdConnectShadowKey({ name: 'openid connect compliant hmac using sha-256', type: 'HMAC' }), false)
  })

  test('does not match unrelated or user-created keys', () => {
    assert.equal(isOpenIdConnectShadowKey({ name: 'Default signing key', type: 'HMAC' }), false)
    assert.equal(isOpenIdConnectShadowKey({ name: 'Tenant manager signing key', type: 'HMAC' }), false)
    assert.equal(isOpenIdConnectShadowKey({ name: 'My custom HMAC key', type: 'HMAC' }), false)
    assert.equal(isOpenIdConnectShadowKey({}), false)
  })
})

describe('isNonSigningSecret()', () => {
  test('matches generic Secret-type key entries', () => {
    assert.equal(isNonSigningSecret({ type: 'Secret' }), true)
  })

  test('does not match actual signing key types', () => {
    assert.equal(isNonSigningSecret({ type: 'HMAC' }), false)
    assert.equal(isNonSigningSecret({ type: 'RSA' }), false)
    assert.equal(isNonSigningSecret({ type: 'EC' }), false)
    assert.equal(isNonSigningSecret({}), false)
  })
})

describe('executeCheckSigningKeys()', () => {
  test('returns evaluations for every key retrieved', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [
          { id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096 },
          { id: 'key-2', name: 'Weak EC', algorithm: 'ES256', length: 256 },
        ],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.equal(result.evaluations.length, 2)
    assert.equal(result.suiteFilter, 'both')
    assert.equal(result.allCompliant, false)
    assert.equal(result.usageScanIncomplete, false)
    assert.equal(result.evaluations[0].inUse, false)
  })

  test('excludes FusionAuth-managed OpenID Connect shadow keys from evaluation, and omits them from excludedShadowKeys when unused', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [
          { id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096, type: 'RSA' },
          { id: 'shadow-256', name: 'OpenID Connect compliant HMAC using SHA-256', algorithm: 'HS256', type: 'HMAC' },
          { id: 'shadow-384', name: 'OpenID Connect compliant HMAC using SHA-384', algorithm: 'HS384', type: 'HMAC' },
          { id: 'shadow-512', name: 'OpenID Connect compliant HMAC using SHA-512', algorithm: 'HS512', type: 'HMAC' },
          { id: 'shadow-tm-256', name: 'Tenant manager OpenID Connect compliant HMAC using SHA-256', algorithm: 'HS256', type: 'HMAC' },
        ],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.evaluations.length, 1)
    assert.equal(result.evaluations[0].id, 'key-1')
    // None of the shadow keys are referenced by anything in this fixture, so none are surfaced.
    assert.equal(result.excludedShadowKeyCount, 0)
    assert.deepEqual(result.excludedShadowKeys, [])
  })

  test('surfaces an excluded shadow key in excludedShadowKeys when it is actually in use', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [
          { id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096, type: 'RSA' },
          { id: 'shadow-256', name: 'OpenID Connect compliant HMAC using SHA-256', algorithm: 'HS256', type: 'HMAC' },
        ],
      })
    nock(FA_HOST)
      .get('/api/tenant')
      .reply(200, {
        tenants: [{
          id: 'tenant-1',
          name: 'Default',
          jwtConfiguration: { accessTokenKeyId: 'shadow-256' },
        }],
      })
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.evaluations.length, 1)
    assert.equal(result.excludedShadowKeyCount, 1)
    assert.deepEqual(result.excludedShadowKeys, [{ id: 'shadow-256', name: 'OpenID Connect compliant HMAC using SHA-256' }])
  })

  test('does not exclude an RSA/EC key whose name coincidentally matches the shadow-key pattern', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [
          { id: 'key-1', name: 'OpenID Connect compliant HMAC using SHA-256', algorithm: 'RS384', length: 4096, type: 'RSA' },
        ],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.evaluations.length, 1)
    assert.equal(result.excludedShadowKeyCount, 0)
  })

  test('excludes generic Secret-type entries from evaluation', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [
          { id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096, type: 'RSA' },
          { id: 'secret-1', name: 'Some stored secret', algorithm: 'None', type: 'Secret' },
        ],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST, strict: true, suite: '1.0' })
    assert.equal(result.evaluations.length, 1)
    assert.equal(result.evaluations[0].id, 'key-1')
    assert.equal(result.excludedSecretKeyCount, 1)
    assert.deepEqual(result.excludedSecretKeys, [{ id: 'secret-1', name: 'Some stored secret' }])
    // The only real signing key is compliant, so even in --strict mode nothing should block —
    // confirming the Secret entry isn't being evaluated as a failing signing key.
    assert.equal(result.hasBlockingFailures, false)
  })

  test('allCompliant is true when every key passes the requested suite', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096 }],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST, suite: '1.0' })
    assert.equal(result.allCompliant, true)
  })

  test('returns a failure result when the API call is unsuccessful', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(500, {})

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, false)
    assert.ok(result.error)
  })

  test('marks a key as in-use when referenced by a tenant jwtConfiguration', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'My Key', algorithm: 'RS384', length: 4096 }],
      })
    nock(FA_HOST)
      .get('/api/tenant')
      .reply(200, {
        tenants: [{
          id: 'tenant-1',
          name: 'Default',
          jwtConfiguration: { accessTokenKeyId: 'key-1', idTokenKeyId: 'key-1' },
        }],
      })
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.evaluations[0].inUse, true)
    assert.equal(result.evaluations[0].usages.length, 2)
    assert.equal(result.evaluations[0].usages[0].entityType, 'tenant')
    assert.equal(result.evaluations[0].usages[0].entityName, 'Default')
  })

  test('marks usageScanIncomplete when a usage-source lookup fails', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'My Key', algorithm: 'RS384', length: 4096 }],
      })
    nock(FA_HOST).get('/api/tenant').reply(500, {})
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.equal(result.usageScanIncomplete, true)
  })

  test('hasBlockingFailures is false when a non-compliant key is unused and --strict is not passed', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Weak EC', algorithm: 'ES256', length: 256 }],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.allCompliant, false)
    assert.equal(result.hasBlockingFailures, false)
  })

  test('hasBlockingFailures is true when a non-compliant key is unused but --strict is passed', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Weak EC', algorithm: 'ES256', length: 256 }],
      })
    mockEmptyUsageSources()

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST, strict: true })
    assert.equal(result.hasBlockingFailures, true)
  })

  test('hasBlockingFailures is true when a non-compliant key is in use, even without --strict', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Weak EC', algorithm: 'ES256', length: 256 }],
      })
    nock(FA_HOST)
      .get('/api/tenant')
      .reply(200, {
        tenants: [{ id: 'tenant-1', name: 'Default', jwtConfiguration: { accessTokenKeyId: 'key-1' } }],
      })
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.hasBlockingFailures, true)
  })

  test('hasBlockingFailures is true for a non-compliant key reported as unused when the usage scan is incomplete', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Weak EC', algorithm: 'ES256', length: 256 }],
      })
    nock(FA_HOST).get('/api/tenant').reply(500, {})
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.usageScanIncomplete, true)
    assert.equal(result.evaluations[0].inUse, false)
    assert.equal(result.hasBlockingFailures, true)
  })
})

describe('buildKeyUsageIndex()', () => {
  test('finds nested key references across different entity types', () => {
    const index = buildKeyUsageIndex([
      {
        entityType: 'application',
        id: 'app-1',
        name: 'My App',
        data: {
          jwtConfiguration: { accessTokenKeyId: 'key-1' },
          samlv2Configuration: {
            keyId: 'key-2',
            logout: { defaultVerificationKeyId: 'key-3' },
          },
        },
      },
      {
        entityType: 'webhook',
        id: 'wh-1',
        name: 'My Webhook',
        data: { signatureConfiguration: { signingKeyId: 'key-1' } },
      },
    ])

    assert.equal(index.get('key-1').length, 2)
    assert.equal(index.get('key-2').length, 1)
    assert.equal(index.get('key-3').length, 1)
    assert.equal(index.get('key-3')[0].field, 'samlv2Configuration.logout.defaultVerificationKeyId')
    assert.equal(index.get('nonexistent'), undefined)
  })

  test('ignores fields that do not end in KeyId', () => {
    const index = buildKeyUsageIndex([
      { entityType: 'tenant', id: 't-1', name: 'T', data: { id: 'key-1', name: 'not a key reference' } },
    ])
    assert.equal(index.size, 0)
  })

  test('indexes each ID in a plural *KeyIds array field', () => {
    const index = buildKeyUsageIndex([
      {
        entityType: 'application',
        id: 'app-1',
        name: 'My App',
        data: {
          jwtConfiguration: {
            accessTokenVerificationKeyIds: ['key-1', 'key-2'],
            idTokenVerificationKeyIds: ['key-2'],
            verificationKeyIds: ['key-3'],
          },
        },
      },
    ])

    assert.equal(index.get('key-1').length, 1)
    assert.equal(index.get('key-1')[0].field, 'jwtConfiguration.accessTokenVerificationKeyIds[0]')
    assert.equal(index.get('key-2').length, 2)
    assert.equal(index.get('key-3').length, 1)
  })

  test('ignores non-string entries within a *KeyIds array', () => {
    const index = buildKeyUsageIndex([
      { entityType: 'tenant', id: 't-1', name: 'T', data: { verificationKeyIds: [null, 42, 'key-1', ''] } },
    ])
    assert.equal(index.get('key-1').length, 1)
    assert.equal(index.size, 1)
  })

  // Every field FusionAuth's own docs list under "Find Every Use of a Key"
  // (https://fusionauth.io/docs/security/tokens-and-keys/signing-key-rotation#find-every-use-of-a-key)
  // must be detected. This test locks that list in as a regression guard —
  // if a future refactor narrows the field-name pattern or the set of
  // entities scanned, this is what should catch it.
  test('detects every key reference field documented in the signing key rotation guide', () => {
    const sources = [
      {
        entityType: 'tenant',
        id: 't-1',
        name: 'Default',
        data: {
          jwtConfiguration: {
            accessTokenKeyId: 'KEY_tenant_accessTokenKeyId',
            accessTokenVerificationKeyIds: ['KEY_tenant_accessTokenVerificationKeyIds'],
            idTokenKeyId: 'KEY_tenant_idTokenKeyId',
            idTokenVerificationKeyIds: ['KEY_tenant_idTokenVerificationKeyIds'],
          },
        },
      },
      {
        entityType: 'application',
        id: 'a-1',
        name: 'My App',
        data: {
          jwtConfiguration: {
            accessTokenKeyId: 'KEY_app_accessTokenKeyId',
            accessTokenVerificationKeyIds: ['KEY_app_accessTokenVerificationKeyIds'],
            idTokenKeyId: 'KEY_app_idTokenKeyId',
            idTokenVerificationKeyIds: ['KEY_app_idTokenVerificationKeyIds'],
          },
          samlv2Configuration: {
            keyId: 'KEY_app_saml_keyId',
            defaultVerificationKeyId: 'KEY_app_saml_defaultVerificationKeyId',
            verificationKeyIds: ['KEY_app_saml_verificationKeyIds'],
            assertionEncryptionConfiguration: {
              keyTransportEncryptionKeyId: 'KEY_app_saml_keyTransportEncryptionKeyId',
            },
            logout: {
              keyId: 'KEY_app_saml_logout_keyId',
              defaultVerificationKeyId: 'KEY_app_saml_logout_defaultVerificationKeyId',
              verificationKeyIds: ['KEY_app_saml_logout_verificationKeyIds'],
              singleLogout: {
                keyId: 'KEY_app_saml_logout_singleLogout_keyId',
              },
            },
          },
        },
      },
      {
        entityType: 'entityType',
        id: 'et-1',
        name: 'My Entity Type',
        data: { jwtConfiguration: { accessTokenKeyId: 'KEY_entityType_accessTokenKeyId' } },
      },
      {
        // External JWT IdP
        entityType: 'identityProvider',
        id: 'idp-externaljwt',
        name: 'External JWT IdP',
        data: { defaultKeyId: 'KEY_idp_defaultKeyId', verificationKeyIds: ['KEY_idp_externalJwt_verificationKeyIds'] },
      },
      {
        // SAML v2 IdP
        entityType: 'identityProvider',
        id: 'idp-saml',
        name: 'SAML v2 IdP',
        data: {
          keyId: 'KEY_idp_saml_keyId',
          requestSigningKeyId: 'KEY_idp_requestSigningKeyId',
          verificationKeyIds: ['KEY_idp_saml_verificationKeyIds'],
        },
      },
      {
        entityType: 'webhook',
        id: 'wh-1',
        name: 'My Webhook',
        data: { signatureConfiguration: { signingKeyId: 'KEY_webhook_signingKeyId' } },
      },
    ]

    const index = buildKeyUsageIndex(sources)

    const expectedKeyIds = [
      'KEY_tenant_accessTokenKeyId',
      'KEY_tenant_accessTokenVerificationKeyIds',
      'KEY_tenant_idTokenKeyId',
      'KEY_tenant_idTokenVerificationKeyIds',
      'KEY_app_accessTokenKeyId',
      'KEY_app_accessTokenVerificationKeyIds',
      'KEY_app_idTokenKeyId',
      'KEY_app_idTokenVerificationKeyIds',
      'KEY_entityType_accessTokenKeyId',
      'KEY_idp_defaultKeyId',
      'KEY_idp_externalJwt_verificationKeyIds',
      'KEY_app_saml_keyTransportEncryptionKeyId',
      'KEY_app_saml_defaultVerificationKeyId',
      'KEY_app_saml_keyId',
      'KEY_app_saml_logout_defaultVerificationKeyId',
      'KEY_app_saml_logout_singleLogout_keyId',
      'KEY_app_saml_logout_keyId',
      'KEY_app_saml_logout_verificationKeyIds',
      'KEY_app_saml_verificationKeyIds',
      'KEY_idp_saml_keyId',
      'KEY_idp_requestSigningKeyId',
      'KEY_idp_saml_verificationKeyIds',
      'KEY_webhook_signingKeyId',
    ]

    for (const keyId of expectedKeyIds) {
      assert.ok(index.has(keyId), `expected ${keyId} to be indexed`)
    }
    assert.equal(index.size, expectedKeyIds.length)
  })
})
