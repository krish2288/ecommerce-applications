import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  loadQaEnv,
  mintSignedJwt,
  queryQaMysqlRows,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  tamperJwtPayload,
  uniqueTag,
} from '../helpers/qa-env.mjs';

function assertNoSensitiveLeak(rawText) {
  expect(rawText).not.toMatch(/Exception|at com\.ecommerce\.|jdbc:mysql|MYSQL_PWD|BEGIN PRIVATE KEY|3307|808[1-6]/i);
}

test.describe.serial('Authentication, Token Tampering & Trust Boundaries', () => {
  test('Authentication rejects missing, malformed, expired, wrong-sig, claimed-tampered, and Basic tokens; prevents role self-assignment', async ({
    request,
  }) => {
    const qaEnv = loadQaEnv();
    const gw = `http://127.0.0.1:${qaEnv.gatewayPort}`;
    const customer = await registerCustomerViaApi(request, 'sec-auth');

    // 0. Baseline control: mintSignedJwt with valid claims/signature succeeds (200 OK), proving negative cases test expiry/role specifically
    const validControlToken = mintSignedJwt({
      subject: customer.userId,
      email: customer.email,
      role: 'CUSTOMER',
      expiresInSeconds: 300,
    });
    expect(
      (await request.get(`${gw}/api/orders/my`, { headers: { authorization: `Bearer ${validControlToken}` } })).status(),
    ).toBe(200);

    // 1. Missing token
    const missingRes = await request.get(`${gw}/api/orders/my`);
    expect(missingRes.status()).toBe(401);
    expect((await missingRes.json())?.errorCode).toBe('UNAUTHORIZED');

    // 2. Malformed JWT
    const malformedRes = await request.get(`${gw}/api/orders/my`, {
      headers: { authorization: 'Bearer not-even-three-parts' },
    });
    expect(malformedRes.status()).toBe(401);

    // 3. Expired JWT signed with active QA key
    const expiredToken = mintSignedJwt({
      subject: customer.userId,
      email: customer.email,
      role: 'CUSTOMER',
      expiresInSeconds: -120,
    });
    const expiredRes = await request.get(`${gw}/api/orders/my`, {
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    expect(expiredRes.status()).toBe(401);

    // 4. Invalid signature (different key)
    const wrongSecretB64 = crypto.randomBytes(48).toString('base64');
    const wrongSigToken = mintSignedJwt({
      subject: customer.userId,
      email: customer.email,
      role: 'ADMIN',
      expiresInSeconds: 300,
      secretOverrideB64: wrongSecretB64,
    });
    const wrongSigRes = await request.get(`${gw}/api/orders`, {
      headers: { authorization: `Bearer ${wrongSigToken}` },
    });
    expect(wrongSigRes.status()).toBe(401);

    // 5. Modified role & subject claims preserving original signature
    const escalatedToken = tamperJwtPayload(customer.token, { role: 'ADMIN', sub: '1' });
    const escalatedRes = await request.get(`${gw}/api/payments`, {
      headers: { authorization: `Bearer ${escalatedToken}` },
    });
    expect(escalatedRes.status()).toBe(401);

    // 6. Unsupported role claim even with valid signature
    const unsupportedRoleToken = mintSignedJwt({
      subject: customer.userId,
      email: customer.email,
      role: 'SUPERADMIN',
      expiresInSeconds: 300,
    });
    const unsupportedRoleRes = await request.get(`${gw}/api/orders/my`, {
      headers: { authorization: `Bearer ${unsupportedRoleToken}` },
    });
    expect(unsupportedRoleRes.status()).toBe(401);

    // 7. Non-Bearer Basic scheme rejected
    const basicRes = await request.get(`${gw}/api/orders/my`, {
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(basicRes.status()).toBe(401);

    // 8. Invalid login credentials cannot establish a session
    const badLoginRes = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: customer.email, password: 'WrongPassword!123' },
    });
    expect(badLoginRes.status()).toBe(401);
    const badLoginBody = await badLoginRes.json();
    expect(badLoginBody?.errorCode).toBe('INVALID_CREDENTIALS');
    expect(badLoginBody?.data?.token).toBeUndefined();

    // 9. Registration with unauthorized "role": "ADMIN" silently downgrades to CUSTOMER in JWT & DB
    const regTag = uniqueTag('sec-esc');
    const regEmail = `${regTag}@brevik.test`;
    const regRes = await request.post(`${BASE_URL}/api/auth/register`, {
      data: {
        firstName: 'Role',
        lastName: 'Tester',
        email: regEmail,
        password: `Pass!${crypto.randomBytes(6).toString('hex')}9`,
        role: 'ADMIN',
        status: 'ACTIVE',
      },
    });
    expect(regRes.status()).toBe(201);
    const regData = (await regRes.json()).data;
    expect(regData.role).toBe('CUSTOMER');
    const regJwtClaims = JSON.parse(Buffer.from(String(regData.token).split('.')[1], 'base64url').toString('utf8'));
    expect(regJwtClaims.role).toBe('CUSTOMER');
    expect(regJwtClaims.sub).toBe(String(regData.userId));
    const dbRole = queryQaMysqlRows(
      `SELECT role FROM ecommerce_user_qa.users WHERE id = ${Number(regData.userId)};`,
    );
    expect(dbRole[0][0]).toBe('CUSTOMER');

    // Newly registered user token cannot access admin endpoint
    const adminAttempt = await request.get(`${gw}/api/orders`, {
      headers: { authorization: `Bearer ${regData.token}` },
    });
    expect(adminAttempt.status()).toBe(403);

    // A second login stays active after logout of the original token, including on non-user routes.
    const login = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: customer.email, password: customer.password },
    });
    expect(login.status()).toBe(200);
    const second = (await login.json()).data.token;
    expect(Boolean(second) && second !== customer.token).toBe(true);
    const originalSession = { headers: { authorization: `Bearer ${customer.token}` } };
    const newSession = { headers: { authorization: `Bearer ${second}` } };
    expect((await request.post(`${BASE_URL}/api/auth/logout`, originalSession)).status()).toBe(204);
    for (const path of ['/api/users/me', '/api/orders/my']) {
      expect((await request.get(BASE_URL + path, originalSession)).status()).toBe(401);
      expect((await request.get(BASE_URL + path, newSession)).status()).toBe(200);
    }

    // QA-only account state changes must take effect without waiting for token expiry.
    const id = Number(customer.userId);
    queryQaMysqlRows(`UPDATE ecommerce_user_qa.users SET status = 'SUSPENDED' WHERE id = ${id}`);
    expect((await request.get(`${BASE_URL}/api/orders/my`, newSession)).status()).toBe(401);
    queryQaMysqlRows(`UPDATE ecommerce_user_qa.users SET status = 'ACTIVE', role = 'ADMIN' WHERE id = ${id}`);
    expect((await request.get(`${BASE_URL}/api/users/me`, newSession)).status()).toBe(401);
    const adminLogin = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: customer.email, password: customer.password },
    });
    expect(adminLogin.status()).toBe(200);
    const adminSession = { headers: { authorization: `Bearer ${(await adminLogin.json()).data.token}` } };
    expect((await request.get(`${BASE_URL}/api/orders`, adminSession)).status()).toBe(200);
    queryQaMysqlRows(`UPDATE ecommerce_user_qa.users SET role = 'CUSTOMER' WHERE id = ${id}`);
    expect((await request.get(`${BASE_URL}/api/orders`, adminSession)).status()).toBe(401);

    // Seed the two possible minute buckets on this isolated QA account to avoid a clock-boundary race.
    for (const [action, limit] of [['login', 10], ['register', 4]]) {
      for (const offset of [0, 60]) {
        queryQaMysqlRows(`
          INSERT INTO ecommerce_user_qa.auth_attempts (window_start, bucket, attempts)
          SELECT FLOOR(UNIX_TIMESTAMP() / 60) * 60 + ${offset},
                 UNHEX(SHA2(CONCAT('${action.toUpperCase()}:', LOWER(email)), 256)), ${limit}
          FROM ecommerce_user_qa.users WHERE id = ${id}
          ON DUPLICATE KEY UPDATE attempts = ${limit}`);
      }
      const limited = await request.post(`${BASE_URL}/api/auth/${action}`, {
        data: { email: customer.email.toUpperCase(), password: customer.password,
          ...(action === 'register' ? { firstName: 'Demo', lastName: 'User' } : {}) },
      });
      expect(limited.status()).toBe(429);
      expect((await limited.json()).errorCode).toBe('RATE_LIMITED');
      expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
      expect(Number(limited.headers()['retry-after'])).toBeLessThanOrEqual(60);
    }
  });

  test('Gateway & downstream services isolate internal endpoints, reject header spoofing, and restrict CORS/actuator/docs', async ({
    request,
  }) => {
    const qaEnv = loadQaEnv();
    const gw = `http://127.0.0.1:${qaEnv.gatewayPort}`;
    const admin = await registerAndPromoteAdmin(request, 'sec-gw-adm');
    const custA = await registerCustomerViaApi(request, 'sec-gw-a');
    const custB = await registerCustomerViaApi(request, 'sec-gw-b');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Trust Boundary Item ${uniqueTag('t')}`,
      sku: uniqueTag('STRUST').toUpperCase(),
      price: 50,
      initialStock: 10,
    });
    const { order } = await createAndPayOrderViaApi(request, custB.token, prod.id, 1);

    // 1. Client-supplied identity/role headers cannot elevate privileges via Gateway OR direct service
    const gwSpoofAdmin = await request.get(`${gw}/api/orders`, {
      headers: {
        authorization: `Bearer ${custA.token}`,
        'X-User-Id': String(custB.userId),
        'X-User-Role': 'ADMIN',
        'X-User-Email': admin.email,
      },
    });
    expect(gwSpoofAdmin.status()).toBe(403);

    const gwSpoofProfile = await request.get(`${gw}/api/users/me`, {
      headers: {
        authorization: `Bearer ${custA.token}`,
        'X-User-Id': String(custB.userId),
        'X-User-Email': custB.email,
      },
    });
    expect(gwSpoofProfile.status()).toBe(200);
    expect((await gwSpoofProfile.json()).data.id).toBe(custA.userId);

    const directNoTokenOrder = await request.get('http://127.0.0.1:8084/api/orders/my', {
      headers: { 'X-User-Id': String(custB.userId), 'X-User-Role': 'ADMIN' },
    });
    expect(directNoTokenOrder.status()).toBe(401);

    const directSpoofUser = await request.get('http://127.0.0.1:8081/api/users/me', {
      headers: {
        authorization: `Bearer ${custA.token}`,
        'X-User-Id': String(custB.userId),
        'X-User-Role': 'ADMIN',
      },
    });
    expect(directSpoofUser.status()).toBe(200);
    expect((await directSpoofUser.json()).data.id).toBe(custA.userId);

    // 2. /api/internal/** blocked completely via Gateway even for ADMIN JWT + real QA internal secret
    const gwInternalOrder = await request.get(`${gw}/api/internal/orders/${order.id}`, {
      headers: {
        authorization: `Bearer ${admin.token}`,
        'X-Internal-Service-Token': qaEnv.internalSecret,
      },
    });
    expect(gwInternalOrder.status()).toBe(403);

    const gwInternalPay = await request.get(`${gw}/api/internal/payments/order/${order.id}`, {
      headers: {
        authorization: `Bearer ${admin.token}`,
        'X-Internal-Service-Token': qaEnv.internalSecret,
      },
    });
    expect(gwInternalPay.status()).toBe(403);

    // 3. Direct internal endpoints on 8084/8085 reject empty, ADMIN JWT, and wrong secret with 401; accept valid secret
    for (const url of [
      `http://127.0.0.1:8084/api/internal/orders/${order.id}`,
      `http://127.0.0.1:8085/api/internal/payments/order/${order.id}`,
    ]) {
      expect((await request.get(url)).status()).toBe(401);
      expect(
        (await request.get(url, { headers: { authorization: `Bearer ${admin.token}` } })).status(),
      ).toBe(401);
      expect(
        (
          await request.get(url, {
            headers: {
              authorization: `Bearer ${admin.token}`,
              'X-Internal-Service-Token': 'wrong-internal-token',
            },
          })
        ).status(),
      ).toBe(401);
      expect(
        (
          await request.get(url, {
            headers: { 'X-Internal-Service-Token': qaEnv.internalSecret },
          })
        ).status(),
      ).toBe(200);
    }

    // 4. Unsupported HTTP methods return sanitized JSON error without stack leakage
    const unsupportedMethodRes = await request.delete(`${gw}/api/orders/${order.id}`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect([403, 405, 500]).toContain(unsupportedMethodRes.status());
    const unsupportedRaw = await unsupportedMethodRes.text();
    assertNoSensitiveLeak(unsupportedRaw);

    // 5. Public vs protected boundaries, CORS, Actuator, and /v3/api-docs
    expect((await request.get(`${gw}/api/products?page=0&size=1`)).status()).toBe(200);
    expect((await request.get(`${gw}/api/categories`)).status()).toBe(200);
    expect((await request.get(`${gw}/api/notifications`)).status()).toBe(401);

    const corsReject = await request.fetch(`${gw}/api/orders/my`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(corsReject.status()).toBe(403);
    expect(corsReject.headers()['access-control-allow-origin']).toBeUndefined();

    const corsAllow = await request.fetch(`${gw}/api/orders/my`, {
      method: 'OPTIONS',
      headers: {
        Origin: `http://localhost:${qaEnv.spaPort}`,
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(corsAllow.status()).toBe(200);
    expect(corsAllow.headers()['access-control-allow-origin']).toBe(`http://localhost:${qaEnv.spaPort}`);

    // Sensitive actuator env/beans blocked; health permitted
    expect((await request.get(`${gw}/actuator/health`)).status()).toBe(200);
    const actEnv = await request.get(`${gw}/actuator/env`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect([401, 403, 404]).toContain(actEnv.status());

    // Under QA GATEWAY_DOCS_PUBLIC=false, /v3/api-docs/user requires ADMIN
    expect((await request.get(`${gw}/v3/api-docs/user`)).status()).toBe(401);
    expect(
      (await request.get(`${gw}/v3/api-docs/user`, { headers: { authorization: `Bearer ${custA.token}` } })).status(),
    ).toBe(403);
  });
});
