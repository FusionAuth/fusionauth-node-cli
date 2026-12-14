import { describe, test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import nock from 'nock'
import { findUnusedSigningKeys } from '../../src/commands/signing-key-prune.js'

beforeEach(() => {
  process.env.NODE_ENV = 'test'
  nock.cleanAll()
})

afterEach(() => {
  assert(nock.isDone(), `Unused nock interceptors: ${JSON.stringify(nock.pendingMocks())}`)
})

const FA_HOST = 'http://localhost:9011'
const API_KEY = 'test-api-key'

function mockUsageSources({ tenants = [], applications = [], identityProviders = [], webhooks = [], entityTypes = [] } = {}) {
  nock(FA_HOST).get('/api/tenant').reply(200, { tenants })
  nock(FA_HOST).get('/api/application').reply(200, { applications })
  nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders })
  nock(FA_HOST).get('/api/webhook').reply(200, { webhooks })
  nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes })
}

describe('findUnusedSigningKeys()', () => {
  test('returns an empty list when every key is referenced', async () => {
    nock(FA_HOST).get('/api/key').reply(200, {
      keys: [{ id: 'key-1', name: 'In Use Key', algorithm: 'RS256' }],
    })
    mockUsageSources({ tenants: [{ id: 't1', name: 'Default', jwtConfiguration: { accessTokenKeyId: 'key-1' } }] })

    const result = await findUnusedSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.deepEqual(result.candidates, [])
  })

  test('returns unreferenced keys, excluding OIDC shadow keys and generic secrets', async () => {
    nock(FA_HOST).get('/api/key').reply(200, {
      keys: [
        { id: 'key-1', name: 'Unused Key', algorithm: 'RS256' },
        { id: 'key-2', name: 'OpenID Connect compliant HMAC using SHA-256', algorithm: 'HS256', type: 'HMAC' },
        { id: 'key-3', name: 'Some Secret', algorithm: 'None', type: 'Secret' },
      ],
    })
    mockUsageSources()

    const result = await findUnusedSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.equal(result.candidates.length, 1)
    assert.equal(result.candidates[0].id, 'key-1')
  })

  test('flags an incomplete usage scan', async () => {
    nock(FA_HOST).get('/api/key').reply(200, { keys: [] })
    nock(FA_HOST).get('/api/tenant').reply(500)
    nock(FA_HOST).get('/api/application').reply(200, { applications: [] })
    nock(FA_HOST).get('/api/identity-provider').reply(200, { identityProviders: [] })
    nock(FA_HOST).get('/api/webhook').reply(200, { webhooks: [] })
    nock(FA_HOST).get('/api/entity/type').reply(200, { entityTypes: [] })

    const result = await findUnusedSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.equal(result.usageScanIncomplete, true)
  })

  test('errors when keys cannot be retrieved', async () => {
    nock(FA_HOST).get('/api/key').reply(500)

    const result = await findUnusedSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, false)
  })
})
