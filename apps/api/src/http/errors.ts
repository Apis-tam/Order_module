import { DomainError, ERROR_CATALOGUE, toErrorBody } from '@fena/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';

/** Parses outside data once, where it enters; a mismatch is 422 with the zod issues. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DomainError('VALIDATION_FAILED', undefined, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

const orderIdSchema = z.uuid();

/** A malformed order id cannot name an order, so it is 404 like an unknown one. */
export function parseOrderId(value: unknown): string {
  const result = orderIdSchema.safeParse(value);
  if (!result.success) throw new DomainError('ORDER_NOT_FOUND');
  return result.data;
}

export const notFoundHandler: RequestHandler = () => {
  throw new DomainError('ROUTE_NOT_FOUND');
};

/** body-parser errors carry `type` and a 4xx `status`. */
function isBodyParserError(error: unknown): error is { type: string; status: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string' &&
    'status' in error &&
    typeof error.status === 'number' &&
    error.status < 500
  );
}

/** Maps every error to the uniform body `{ error: { code, message, details? } }`; no stacks. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, _next) => {
    let domainError: DomainError;
    if (error instanceof DomainError) {
      domainError = error;
    } else if (isBodyParserError(error)) {
      domainError = new DomainError('VALIDATION_FAILED', 'The request body is not valid JSON.', {
        reason: error.type,
      });
    } else {
      logger.error({ err: error }, 'Unhandled error');
      domainError = new DomainError('INTERNAL_ERROR');
    }
    res.status(ERROR_CATALOGUE[domainError.code].httpStatus).json(toErrorBody(domainError));
  };
}
