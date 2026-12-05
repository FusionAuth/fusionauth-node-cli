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

  test('ES256 (P-256) is never compliant', () => {
    const result = evaluateCnsa1('ES256', 256)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /P-384/)
  })

  test('RSA with modulus >= 3072 bits is compliant', () => {
    assert.equal(evaluateCnsa1('RS256', 3072).compliant, true)
    assert.equal(evaluateCnsa1('RS384', 4096).compliant, true)
  })

  test('RSA with modulus < 3072 bits is non-compliant', () => {
    const result = evaluateCnsa1('RS256', 2048)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /3072/)
  })

  test('RSA with unknown length is non-compliant', () => {
    const result = evaluateCnsa1('RS256', null)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /unknown/)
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

  test('HS384/HS512 with unknown key length are non-compliant', () => {
    const result = evaluateCnsa1('HS512', null)
    assert.equal(result.compliant, false)
    assert.match(result.reasons[0], /unknown/)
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

    const result = await executeCheckSigningKeys({ key: API_KEY, host: FA_HOST })
    assert.equal(result.success, true)
    assert.equal(result.evaluations.length, 2)
    assert.equal(result.suiteFilter, 'both')
    assert.equal(result.allCompliant, false)
  })

  test('allCompliant is true when every key passes the requested suite', async () => {
    nock(FA_HOST)
      .get('/api/key')
      .reply(200, {
        keys: [{ id: 'key-1', name: 'Good RSA', algorithm: 'RS384', length: 4096 }],
      })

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
})
