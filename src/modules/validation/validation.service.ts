import type { EchoInput } from "./validation.schema.js";

export function echoMessage(input: EchoInput) {
  return {
    message: Array.from({ length: input.query.repeat }, () => input.body.message).join(" "),
  };
}
