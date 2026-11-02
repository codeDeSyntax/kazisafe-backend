import type { Request, Response } from "express";
import type { EchoInput } from "./validation.schema.js";
import { echoMessage } from "./validation.service.js";

export function echoController(
  _req: Request,
  res: Response<unknown, { validated: EchoInput }>,
): void {
  res.json(echoMessage(res.locals.validated));
}
