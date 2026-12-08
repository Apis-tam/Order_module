import { createPool } from '@fena/db';
import { TestClock } from '@fena/db/test-support';
import { ERROR_CATALOGUE, type ApiErrorBody } from '@fena/shared';
import { pino } from 'pino';
import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { UNKNOWN_ORDER_ID, useTestApi } from './helpers';

const t = useTestApi();

describe('uniform errors and health', () => {
  it('GET /health is 200 when the database answers', async () => {
    const response = await t.http().get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('an unknown route is 404 with the uniform error body', async () => {
    const response = await t.http().get('/api/nothing-here');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'ROUTE_NOT_FOUND', message: ERROR_CATALOGUE.ROUTE_NOT_FOUND.message },
    });
  });

  it('malformed JSON is 422 VALIDATION_FAILED', async () => {
    const response = await t
      .http()
      .post('/api/orders')
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    expect(response.status).toBe(422);
    expect((response.body as ApiErrorBody).error.code).toBe('VALIDATION_FAILED');
  });

  it('a validation error lists the offending fields', async () => {
    const response = await t.http().post('/api/orders').send({ email: 'x', items: [] });
    expect(response.status).toBe(422);
    const { details } = (response.body as ApiErrorBody).error;
    expect(details).toEqual({
      issues: expect.arrayContaining([
        expect.objectContaining({ path: 'email' }),
        expect.objectContaining({ path: 'items' }),
      ]) as unknown,
    });
  });

  it('an unexpected failure is 500 INTERNAL_ERROR without a stack trace', async () => {
    const failingClock = () => Promise.reject(new Error('secret internal detail'));
    const app = createApp({
      pool: t.pool,
      clock: failingClock,
      config: t.deps.config,
      logger: pino({ level: 'silent' }),
    });
    await t.seed({});
    const response = await supertest(app).post(`/api/orders/${UNKNOWN_ORDER_ID}/refund`).send({});
    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: ERROR_CATALOGUE.INTERNAL_ERROR.message },
    });
    expect(JSON.stringify(response.body)).not.toContain('secret');
  });

  it('GET /health is 503 when the database is unreachable', async () => {
    const deadPool = createPool('postgres://postgres:postgres@127.0.0.1:1/none', {
      connectionTimeoutMillis: 500,
    });
    const app = createApp({
      pool: deadPool,
      clock: new TestClock().read,
      config: t.deps.config,
      logger: pino({ level: 'silent' }),
    });
    const response = await supertest(app).get('/health');
    expect(response.status).toBe(503);
    expect((response.body as ApiErrorBody).error.code).toBe('SERVICE_UNAVAILABLE');
    await deadPool.end();
  });
});
