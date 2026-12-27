/* ------------------------------------------------------------------
   DIGITAL SMART ID — signed QR credentials (real Ed25519)
   The QR token is a compact JWS-like structure:

     base64url(header) . base64url(payload) . base64url(signature)

   - alg: EdDSA (Ed25519) — signed with Node's native crypto.
   - The payload contains NO personal data: only version, issuer,
     unique token id (jti), issued-at, expiry and a random nonce.
   - The server keeps a registry of issued jti values. Identity is
     only revealed after the signature, expiry and registry checks pass.
   ------------------------------------------------------------------ */
import crypto from 'node:crypto';

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function fromB64url(str) {
  return Buffer.from(str, 'base64url');
}

export function createKeyMaterial() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const fingerprint = crypto.createHash('sha256').update(der).digest('hex');
  const kid = fingerprint.slice(0, 12);
  return {
    alg: 'EdDSA',
    kid,
    publicKeyPem,
    privateKeyPem,
    fingerprint: fingerprint.match(/.{1,4}/g).slice(0, 8).join(' '),
    createdAt: Date.now(),
  };
}

/**
 * Issue a short-lived signed credential token.
 * @param {object} keys  key material from the store
 * @param {object} opts  { ttlSec, nowSec, scenario }
 */
export function signToken(keys, { ttlSec = 120, nowSec = Math.floor(Date.now() / 1000), scenario = 'valid' } = {}) {
  const header = { alg: 'EdDSA', typ: 'DSID-CRED', kid: keys.kid };
  const jti = `c_${crypto.randomBytes(12).toString('base64url')}`;

  let iat = nowSec;
  let exp = nowSec + ttlSec;
  if (scenario === 'expired') {
    iat = nowSec - Math.max(180, ttlSec + 60);
    exp = nowSec - 60; // signed correctly but already outside its validity window
  }

  const payload = {
    v: 1,
    iss: 'digital-smart-id.local',
    jti,
    iat,
    exp,
    nonce: crypto.randomBytes(8).toString('base64url'),
  };

  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = crypto.sign(null, Buffer.from(signingInput), keys.privateKeyPem);
  const token = `${signingInput}.${signature.toString('base64url')}`;

  return {
    token,
    header,
    payload,
    jti,
    scenario,
    issuedAt: iat * 1000,
    expiresAt: exp * 1000,
    ttlSec: Math.max(0, exp - nowSec),
  };
}

/**
 * Parse and cryptographically verify a token (signature + expiry).
 * Does not touch the registry — the caller resolves jti → student.
 */
export function verifyToken(keys, token, nowSec = Math.floor(Date.now() / 1000)) {
  const fail = (reason, extra = {}) => ({ ok: false, signatureValid: false, expired: false, reason, ...extra });
  if (typeof token !== 'string' || token.length > 4096) return fail('MALFORMED');
  const parts = token.trim().split('.');
  if (parts.length !== 3) return fail('MALFORMED');

  let header;
  let payload;
  try {
    header = JSON.parse(fromB64url(parts[0]).toString('utf8'));
    payload = JSON.parse(fromB64url(parts[1]).toString('utf8'));
  } catch (_) {
    return fail('MALFORMED');
  }
  if (!header || !payload || typeof header !== 'object' || typeof payload !== 'object') return fail('MALFORMED');
  if (header.alg !== 'EdDSA') return fail('UNSUPPORTED_ALG', { header, payload });
  if (header.kid !== keys.kid) return fail('UNKNOWN_KEY', { header, payload });

  let signatureOk = false;
  try {
    const sig = fromB64url(parts[2]);
    signatureOk = sig.length === 64 && crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), keys.publicKeyPem, sig);
  } catch (_) {
    signatureOk = false;
  }
  if (!signatureOk) return fail('BAD_SIGNATURE', { header, payload });

  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  if (!Number.isFinite(exp) || !Number.isFinite(iat) || !payload.jti) return fail('MALFORMED', { header, payload });
  if (exp <= nowSec) return { ok: false, signatureValid: true, expired: true, reason: 'EXPIRED', header, payload };
  if (iat > nowSec + 30) return { ok: false, signatureValid: true, expired: false, reason: 'NOT_YET_VALID', header, payload };

  return { ok: true, signatureValid: true, expired: false, reason: null, header, payload };
}

/**
 * Issue an Ed25519-signed campus bill QR token for ledger accounting.
 */
export function signBillToken(keys, {
  billId, title, amount, merchant = 'Campus Canteen', ref = '', cycleKey = '', ttlSec = 24 * 3600,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const header = { alg: 'EdDSA', typ: 'DSID-BILL', kid: keys.kid };
  const jti = `b_${crypto.randomBytes(10).toString('base64url')}`;
  const iat = nowSec;
  const exp = nowSec + Math.max(60, Number(ttlSec) || 86400);
  const payload = {
    v: 1,
    iss: 'digital-smart-id.local',
    kind: 'bill',
    jti,
    billId: String(billId || jti),
    title: String(title || 'Campus Bill').slice(0, 80),
    amount: Math.round((Number(amount) || 0) * 100) / 100,
    merchant: String(merchant || 'Campus Canteen').slice(0, 60),
    ref: String(ref || '').slice(0, 40),
    cycleKey: String(cycleKey || '').slice(0, 12),
    iat,
    exp,
    nonce: crypto.randomBytes(6).toString('base64url'),
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = crypto.sign(null, Buffer.from(signingInput), keys.privateKeyPem);
  const token = `${signingInput}.${signature.toString('base64url')}`;
  return { token, header, payload, jti, issuedAt: iat * 1000, expiresAt: exp * 1000 };
}

/**
 * Cryptographically verify an Ed25519-signed campus bill QR token.
 */
export function verifyBillToken(keys, token, nowSec = Math.floor(Date.now() / 1000)) {
  const fail = (reason, extra = {}) => ({ ok: false, signatureValid: false, expired: false, reason, ...extra });
  if (typeof token !== 'string' || token.length > 4096) return fail('MALFORMED');
  const parts = token.trim().split('.');
  if (parts.length !== 3) return fail('MALFORMED');
  let header;
  let payload;
  try {
    header = JSON.parse(fromB64url(parts[0]).toString('utf8'));
    payload = JSON.parse(fromB64url(parts[1]).toString('utf8'));
  } catch (_) {
    return fail('MALFORMED');
  }
  if (!header || !payload || typeof header !== 'object' || typeof payload !== 'object') return fail('MALFORMED');
  if (header.typ !== 'DSID-BILL' || payload.kind !== 'bill') return fail('NOT_A_BILL', { header, payload });
  if (header.alg !== 'EdDSA') return fail('UNSUPPORTED_ALG', { header, payload });
  if (header.kid !== keys.kid) return fail('UNKNOWN_KEY', { header, payload });
  let signatureOk = false;
  try {
    const sig = fromB64url(parts[2]);
    signatureOk = sig.length === 64 && crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), keys.publicKeyPem, sig);
  } catch (_) {
    signatureOk = false;
  }
  if (!signatureOk) return fail('BAD_SIGNATURE', { header, payload });
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || !payload.jti) return fail('MALFORMED', { header, payload });
  if (exp <= nowSec) return { ok: false, signatureValid: true, expired: true, reason: 'EXPIRED', header, payload };
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) return fail('INVALID_AMOUNT', { header, payload });
  return { ok: true, signatureValid: true, expired: false, reason: null, header, payload, sigPreview: `${parts[2].slice(0, 12)}…${parts[2].slice(-8)}` };
}
