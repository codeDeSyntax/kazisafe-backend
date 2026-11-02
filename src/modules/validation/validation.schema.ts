import { z } from "zod";

export const echoSchema = z.object({
  body: z.strictObject({ message: z.string().trim().min(1).max(500) }),
  query: z.strictObject({ repeat: z.coerce.number().int().min(1).max(3).default(1) }),
  params: z.strictObject({}),
});
export type EchoInput = z.infer<typeof echoSchema>;
