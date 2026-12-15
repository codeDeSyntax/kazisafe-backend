import { z } from "zod";
import { phoneSchema } from "../safety/safety.schemas.js";

export const jobInput = z.strictObject({
  title: z.string().trim().min(2, "Enter a clear job title").max(120),
  trade: z.string().trim().min(2, "Specify the trade needed").max(80),
  location: z.string().trim().min(3, "Enter a location or area").max(300),
  clientName: z.string().trim().max(100).default(""),
  clientPhone: z.union([z.literal(""), phoneSchema]).default(""),
  description: z.string().trim().max(1000).default(""),
  budget: z.string().trim().max(80).default(""),
  scheduledFor: z.union([z.iso.datetime(), z.null()]).optional().default(null),
});

export type JobInputData = z.infer<typeof jobInput>;
