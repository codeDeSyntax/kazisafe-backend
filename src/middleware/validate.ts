import type { RequestHandler } from "express";
import type { z } from "zod";

// Express 5 query is a getter; keep parsed input in response locals.
export function validate<T extends z.ZodType>(schema: T): RequestHandler {
  return (req, res, next) => {
    res.locals.validated = schema.parse({ body: req.body, query: req.query, params: req.params });
    next();
  };
}
