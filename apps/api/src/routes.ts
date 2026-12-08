import {
  createOrderRequestSchema,
  DomainError,
  listOrdersQuerySchema,
  paymentRequestSchema,
  refundRequestSchema,
  toErrorBody,
} from '@fena/shared';
import { Router } from 'express';
import type { AppDeps } from './deps';
import { parseInput, parseOrderId } from './http/errors';
import { createOrder } from './orders/create-order';
import { recordPaymentAttempt, requestRefund } from './orders/order-actions';
import { prepareOrder, toQuoteDto } from './orders/order-draft';
import { getOrderDetails, listOrders } from './orders/read-orders';
import { listProducts } from './products';

/** The HTTP surface of the API (requirements section 9). Handlers only parse and delegate. */
export function apiRouter(deps: AppDeps): Router {
  const router = Router();

  // The VAT rates come with the catalogue, so the UI can show a cart total with the same rates
  // and the same pricing function as the API (OQ-5).
  router.get('/products', async (_req, res) => {
    res.json({ products: await listProducts(deps.pool), vatRatesBp: deps.config.vatRatesBp });
  });

  // OQ-5: price preview with the same pricing function; reserves nothing.
  router.post('/orders/quote', async (req, res) => {
    const request = parseInput(createOrderRequestSchema, req.body);
    const draft = await prepareOrder(deps.pool, request, deps.config.vatRatesBp);
    res.json({ quote: toQuoteDto(draft) });
  });

  router.post('/orders', async (req, res) => {
    const request = parseInput(createOrderRequestSchema, req.body);
    const orderId = await createOrder(deps, request);
    res
      .status(201)
      .location(`/api/orders/${orderId}`)
      .json({ order: await getOrderDetails(deps, orderId) });
  });

  router.get('/orders', async (req, res) => {
    const { email } = parseInput(listOrdersQuerySchema, req.query);
    res.json({ orders: await listOrders(deps, email) });
  });

  router.get('/orders/:id', async (req, res) => {
    res.json({ order: await getOrderDetails(deps, parseOrderId(req.params.id)) });
  });

  router.post('/orders/:id/payments', async (req, res) => {
    const orderId = parseOrderId(req.params.id);
    const request = parseInput(paymentRequestSchema, req.body);
    const attempt = await recordPaymentAttempt(deps, orderId, request);
    res.json({ attempt, order: await getOrderDetails(deps, orderId) });
  });

  router.post('/orders/:id/refund', async (req, res) => {
    const orderId = parseOrderId(req.params.id);
    parseInput(refundRequestSchema, req.body ?? {});
    await requestRefund(deps, orderId);
    res.status(202).json({ order: await getOrderDetails(deps, orderId) });
  });

  return router;
}

export function healthRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/health', async (_req, res) => {
    try {
      await deps.pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch (error) {
      deps.logger.warn({ err: error }, 'Health check failed');
      res.status(503).json(toErrorBody(new DomainError('SERVICE_UNAVAILABLE')));
    }
  });
  return router;
}
