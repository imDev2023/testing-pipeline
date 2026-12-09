import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** One call the bot made of the Bot API: its method and the JSON it sent. */
export type TelegramCall = { method: string; payload: Record<string, unknown> };

/**
 * A Bot API that answers sendMessage and answerCallbackQuery as Telegram does, recording every call, for
 * the lookups' tests (#132). `refuse` answers a call with Telegram's refusal instead, when it returns one.
 */
export function fakeTelegram(refuse: (call: TelegramCall) => { status: number; description: string; retry_after?: number; migrate_to_chat_id?: number } | null = () => null): Promise<{ server: Server; url: string; calls: TelegramCall[]; close: () => Promise<void> }> {
  const calls: TelegramCall[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const method = req.url!.split("/").pop()!;
      const payload = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const call = { method, payload };
      calls.push(call);
      const answer = (status: number, json: object) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      const refusal = refuse(call);
      if (refusal) return answer(refusal.status, { ok: false, error_code: refusal.status, description: refusal.description, ...(refusal.retry_after || refusal.migrate_to_chat_id ? { parameters: { ...(refusal.retry_after ? { retry_after: refusal.retry_after } : {}), ...(refusal.migrate_to_chat_id ? { migrate_to_chat_id: refusal.migrate_to_chat_id } : {}) } } : {}) });
      if (method === "sendMessage") return answer(200, { ok: true, result: { message_id: calls.length, date: 0, chat: { id: payload.chat_id, type: "private" }, text: payload.text, entities: payload.entities } });
      if (method === "answerCallbackQuery") return answer(200, { ok: true, result: true });
      return answer(404, { ok: false, error_code: 404, description: "Not Found" });
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, close: () => new Promise<void>((r) => server.close(() => r())) }),
    ),
  );
}
