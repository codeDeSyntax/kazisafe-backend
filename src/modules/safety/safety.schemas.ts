import { z } from "zod";

export const idSchema = z.uuid();
export const phoneSchema = z
  .string()
  .trim()
  .min(7, "Phone number must have at least 7 characters")
  .max(30, "Phone number cannot exceed 30 characters")
  .regex(/^[+]?[\d\s\-().]{7,30}$/, "Enter a valid phone number");
export const profileInput = z.strictObject({
  name: z.string().trim().min(2).max(100),
  phone: phoneSchema,
  trade: z.string().trim().min(2).max(80),
});
export const registerInput = profileInput.extend({
  email: z.email().trim().toLowerCase().max(254),
  password: z.string().min(12).max(128),
});
export const loginInput = z.strictObject({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
});
export const contactInput = z.strictObject({
  name: z.string().trim().min(2).max(100),
  phone: phoneSchema,
  relationship: z.string().trim().min(2).max(60),
  receiveAlerts: z.boolean().default(false),
  shareLocation: z.boolean().default(false),
});
export const contactPermissions = contactInput
  .pick({ receiveAlerts: true, shareLocation: true })
  .partial();
export const visitInput = z
  .strictObject({
    clientName: z.string().trim().min(2).max(100),
    clientPhone: z.union([z.literal(""), phoneSchema]).default(""),
    destination: z.string().trim().min(5).max(300),
    work: z.string().trim().min(2).max(300),
    appointment: z.iso.datetime(),
    expectedReturn: z.iso.datetime(),
    intervalMinutes: z.number().int().min(5).max(240),
    contactIds: z
      .array(idSchema)
      .max(20)
      .transform((ids) => [...new Set(ids)]),
  })
  .refine((v) => Date.parse(v.expectedReturn) > Date.parse(v.appointment), {
    path: ["expectedReturn"],
    message: "Return must follow the appointment",
  });
export const locationInput = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100000),
  recordedAt: z.iso.datetime(),
});
