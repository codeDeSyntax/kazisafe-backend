import { z } from "zod";

export interface PushGateway {
  send(deviceToken: string, alertId: string): Promise<string>;
  receipt(ticket: string): Promise<"pending" | "provider_accepted">;
}
export class PushFailure extends Error {
  constructor(
    readonly code: string,
    readonly permanent = false,
  ) {
    super(code);
  }
}
const itemSchema = z.object({
  status: z.enum(["ok", "error"]),
  id: z.string().optional(),
  details: z.object({ error: z.string() }).optional(),
});
export class ExpoPushGateway implements PushGateway {
  constructor(private readonly accessToken?: string) {}
  private async call(path: string, payload: unknown): Promise<unknown> {
    let response: globalThis.Response;
    try {
      response = await fetch("https://exp.host/--/api/v2/push/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.accessToken ? { Authorization: "Bearer " + this.accessToken } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new PushFailure("PROVIDER_UNAVAILABLE");
    }
    if (!response.ok)
      throw new PushFailure(
        "PROVIDER_HTTP_" + response.status,
        response.status >= 400 && response.status < 500 && response.status !== 429,
      );
    return response.json();
  }
  private check(item: z.infer<typeof itemSchema>) {
    if (item.status === "error")
      throw new PushFailure(
        item.details?.error === "DeviceNotRegistered"
          ? "DEVICE_NOT_REGISTERED"
          : "PROVIDER_REJECTED",
        true,
      );
  }
  async send(deviceToken: string, alertId: string): Promise<string> {
    const payload = await this.call("send", {
      to: deviceToken,
      title: "KaziSafe safety alert",
      body: "Open KaziSafe to view an authorized safety alert.",
      sound: "default",
      channelId: "safety",
      priority: "high",
      ttl: 86400,
      data: { alertId },
    });
    const parsed = z
      .object({ data: z.union([itemSchema, z.array(itemSchema).min(1)]) })
      .parse(payload);
    const item = Array.isArray(parsed.data) ? parsed.data[0]! : parsed.data;
    this.check(item);
    if (!item.id) throw new PushFailure("MISSING_PROVIDER_TICKET");
    return item.id;
  }
  async receipt(ticket: string): Promise<"pending" | "provider_accepted"> {
    const payload = z
      .object({ data: z.record(z.string(), itemSchema) })
      .parse(await this.call("getReceipts", { ids: [ticket] }));
    const item = payload.data[ticket];
    if (!item) return "pending";
    this.check(item);
    return "provider_accepted";
  }
}
