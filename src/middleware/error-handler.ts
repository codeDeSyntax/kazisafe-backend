import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../shared/errors.js";

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, "Route not found", "NOT_FOUND"));
};
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  let failure =
    error instanceof AppError
      ? error
      : new AppError(500, "An unexpected error occurred", "INTERNAL_ERROR");
  if (error instanceof ZodError) {
    const message =
      error.issues
        .map((issue) => issue.message)
        .filter(Boolean)
        .join(". ") || "Request validation failed";
    failure = new AppError(
      400,
      message,
      "VALIDATION_ERROR",
      error.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
        message: issue.message,
      })),
    );
  } else if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  ) {
    failure = new AppError(409, "This account, active visit or record already exists", "CONFLICT");
  } else if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2025"
  ) {
    failure = new AppError(404, "Record not found", "NOT_FOUND");
  } else if (typeof error === "object" && error !== null && "type" in error) {
    if (error.type === "entity.parse.failed")
      failure = new AppError(400, "Request body contains invalid JSON", "INVALID_JSON");
    if (error.type === "entity.too.large")
      failure = new AppError(413, "Request body is too large", "PAYLOAD_TOO_LARGE");
    if (error.type === "encoding.unsupported" || error.type === "charset.unsupported")
      failure = new AppError(415, "Unsupported request encoding", "UNSUPPORTED_ENCODING");
  }
  if (failure.statusCode >= 500) {
    req.log?.error?.({ err: error }, "Request failed");
  } else if (failure.statusCode >= 400) {
    req.log?.warn?.({ failure, err: error }, "Client request error");
  }
  res.status(failure.statusCode).json({
    error: {
      code: failure.code,
      message: failure.message,
      requestId: req.id,
      ...(failure.details === undefined ? {} : { details: failure.details }),
    },
  });
};
