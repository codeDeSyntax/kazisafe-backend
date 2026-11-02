import { Router } from "express";
import { validate } from "../../middleware/validate.js";
import { AppError } from "../../shared/errors.js";
import { echoController } from "./validation.controller.js";
import { echoSchema } from "./validation.schema.js";

export const validationRouter = Router();
validationRouter.post(
  "/echo",
  (req, _res, next) => {
    if (!req.is("application/json"))
      throw new AppError(415, "Content-Type must be application/json", "UNSUPPORTED_MEDIA_TYPE");
    next();
  },
  validate(echoSchema),
  echoController,
);
validationRouter.all("/echo", (_req, res, next) => {
  res.setHeader("Allow", "POST");
  next(new AppError(405, "Method not allowed", "METHOD_NOT_ALLOWED"));
});
