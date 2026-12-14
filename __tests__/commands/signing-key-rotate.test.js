import { describe, test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import nock from 'nock'
import { executeRotateSigningKey } from '../../src/commands/signing-key-rotate.js'

beforeEach(() => {
  process.env.NODE_ENV = 'test'
  nock.cleanAll()
})

afterEach(() => {
  assert(nock.isDone(), `Unused nock interceptors: ${JSON.stringify(nock.pendingMocks())}`)
})

const FA_HOST = 'http://localhost:9011'
const API_KEY = 'test-api-key'
const OLD_KEY_ID = '11111111-1111-1111-1111-111111111111'
const NEW_KEY_ID = '22222222-2222-2222-2222-222222222222'
const TENANT_ID = '33333333-3333-3333-3333-333333333333'
const APP_ID = '44444444-4444-4444-4444-444444444444'

const OLD_KEY = { id: OLD_KEY_ID, name: 'Old Key', algorithm: 'RS256', length: 2048 }
const NEW_KEY = { id: NEW_KEY_ID, name: 'New Key', algorithm: 'RS256', length: 2048 }

const BASE_OPTIONS = { key: API_KEY, host: FA_HOST }

describe('executeRotateSigningKey()', () => {
  test('rejects when both --access-token-only and --id-token-only are passed', async () => {
    const result = await executeRotateSigningKey({
      ...BASE_OPTIONS,
      target: 'tenant',
      id: TENANT_ID,
      oldKeyId: OLD_KEY_ID,
      accessTokenOnly: true,
      idTokenOnly: true,
    })
    assert.equal(result.success, false)
    assert.match(result.error, /cannot both be passed/)
  })

  test('errors when old key does not exist', async () => {
    nock(FA_HOST).get(`/api/key/${OLD_KEY_ID}`).reply(404, {})

    const result = await executeRotateSigningKey({
      ...BASE_OPTIONS,
      target: 'tenant',
      id: TENANT_ID,
      oldKeyId: OLD_KEY_ID,
    })
    assert.equal(result.success, false)
    assert.match(result.error, /does not exist/)
  })

  test('generates a new key using the old key\'s algorithm/length when --new-key-id is omitted, and rotates both token types by default', async () => {
    nock(FA_HOST).get(`/api/key/${OLD_KEY_ID}`).reply(200, { key: OLD_KEY })
    nock(FA_HOST)
      .post(/\/api\/key\/.+/, (body) => {
        assert.equal(body.key.algorithm, 'RS256')
        assert.equal(body.key.length, 2048)
        return true
      })
      .reply(200, { key: NEW_KEY })
    nock(FA_HOST).get(`/api/tenant/${TENANT_ID}`).reply(200, {
      tenant: { id: TENANT_ID, jwtConfiguration: {} },
    })
    nock(FA_HOST)
      .patch(`/api/tenant/${TENANT_ID}`, (body) => {
        assert.equal(body.tenant.jwtConfiguration.accessTokenKeyId, NEW_KEY_ID)
        assert.equal(body.tenant.jwtConfiguration.idTokenKeyId, NEW_KEY_ID)
        assert.deepEqual(body.tenant.jwtConfiguration.accessTokenVerificationKeyIds, [OLD_KEY_ID])
        assert.deepEqual(body.tenant.jwtConfiguration.idTokenVerificationKeyIds, [OLD_KEY_ID])
        return true
      })
      .reply(200, { tenant: { id: TENANT_ID } })

    const result = await executeRotateSigningKey({
      ...BASE_OPTIONS,
      target: 'tenant',
      id: TENANT_ID,
      oldKeyId: OLD_KEY_ID,
    })

    assert.equal(result.success, true)
    assert.equal(result.newKey.id, NEW_KEY_ID)
    assert.equal(result.oldKey.id, OLD_KEY_ID)
    assert.equal(result.rotatedAccessToken, true)
    assert.equal(result.rotatedIdToken, true)
  })

  test('--access-token-only only rotates the access token key, and reuses an existing --new-key-id instead of generating one', async () => {
    nock(FA_HOST).get(`/api/key/${OLD_KEY_ID}`).reply(200, { key: OLD_KEY })
    nock(FA_HOST).get(`/api/key/${NEW_KEY_ID}`).reply(200, { key: NEW_KEY })
    nock(FA_HOST).get(`/api/application/${APP_ID}`).reply(200, {
      application: { id: APP_ID, jwtConfiguration: { idTokenKeyId: 'some-other-key', accessTokenVerificationKeyIds: ['existing-verification-key'] } },
    })
    nock(FA_HOST)
      .patch(`/api/application/${APP_ID}`, (body) => {
        assert.equal(body.application.jwtConfiguration.accessTokenKeyId, NEW_KEY_ID)
        assert.equal(body.application.jwtConfiguration.idTokenKeyId, undefined)
        assert.deepEqual(body.application.jwtConfiguration.accessTokenVerificationKeyIds, ['existing-verification-key', OLD_KEY_ID])
        return true
      })
      .reply(200, { application: { id: APP_ID } })

    const result = await executeRotateSigningKey({
      ...BASE_OPTIONS,
      target: 'application',
      id: APP_ID,
      oldKeyId: OLD_KEY_ID,
      newKeyId: NEW_KEY_ID,
      accessTokenOnly: true,
    })

    assert.equal(result.success, true)
    assert.equal(result.rotatedAccessToken, true)
    assert.equal(result.rotatedIdToken, false)
  })

  test('errors when the target entity does not exist', async () => {
    nock(FA_HOST).get(`/api/key/${OLD_KEY_ID}`).reply(200, { key: OLD_KEY })
    nock(FA_HOST).get(`/api/key/${NEW_KEY_ID}`).reply(200, { key: NEW_KEY })
    nock(FA_HOST).get(`/api/application/${APP_ID}`).reply(404, {})

    const result = await executeRotateSigningKey({
      ...BASE_OPTIONS,
      target: 'application',
      id: APP_ID,
      oldKeyId: OLD_KEY_ID,
      newKeyId: NEW_KEY_ID,
    })
    assert.equal(result.success, false)
    assert.match(result.error, /does not exist/)
  })
})
