interface Env {
  DB: D1Database;
  TURNSTILE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  CONTACT_TO_EMAIL?: string;
  CONTACT_FROM_EMAIL?: string;
}

interface ContactValues {
  company: string;
  name: string;
  email: string;
  message: string;
  turnstileToken: string;
}

type RawPayload = Record<string, unknown>;

const GENERIC_ERROR_MESSAGE = "送信に失敗しました。時間をおいて再度お試しください。";
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method !== "POST") {
    return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 405, {
      Allow: "POST"
    });
  }

  try {
    if (!isSupportedContentType(request)) {
      console.error("Unsupported content type:", request.headers.get("content-type"));
      return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 415);
    }

    let payload: RawPayload;
    try {
      payload = await readPayload(request);
    } catch (error) {
      console.error("Request payload parsing failed:", error);
      return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 400);
    }

    const validation = validatePayload(payload);

    if (!validation.ok) {
      console.error("Validation failed:", validation.reason);
      return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 400);
    }

    const turnstileOk = await verifyTurnstile(validation.values.turnstileToken, request, env);
    if (!turnstileOk) {
      return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 400);
    }

    const createdAt = new Date().toISOString();
    await saveContact(env, validation.values, createdAt);
    await sendNotification(env, validation.values, createdAt);

    return json({ ok: true });
  } catch (error) {
    console.error("Contact API failed:", error);
    return json({ ok: false, message: GENERIC_ERROR_MESSAGE }, 500);
  }
};

function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...JSON_HEADERS,
      ...headers
    }
  });
}

function isSupportedContentType(request: Request): boolean {
  const contentType = getMediaType(request);
  return contentType === "application/json" || contentType === "application/x-www-form-urlencoded";
}

async function readPayload(request: Request): Promise<RawPayload> {
  const contentType = getMediaType(request);

  if (contentType === "application/json") {
    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      throw new RequestError("JSON body could not be parsed.", error);
    }
    if (!isRecord(body)) {
      throw new RequestError("JSON body must be an object.");
    }
    return body;
  }

  const text = await request.text();
  const params = new URLSearchParams(text);
  const payload: RawPayload = {};

  for (const [key, value] of params.entries()) {
    payload[key] = value;
  }

  return payload;
}

function validatePayload(payload: RawPayload):
  | { ok: true; values: ContactValues }
  | { ok: false; reason: string } {
  const company = readOptionalString(payload.company);
  const name = readRequiredString(payload.name);
  const email = readRequiredString(payload.email);
  const message = readRequiredString(payload.message);
  const consent = payload.consent;
  const turnstileToken = readRequiredString(payload["cf-turnstile-response"]);

  if (company === null) {
    return { ok: false, reason: "company must be a string" };
  }
  if (name === null) {
    return { ok: false, reason: "name is required" };
  }
  if (email === null) {
    return { ok: false, reason: "email is required" };
  }
  if (message === null) {
    return { ok: false, reason: "message is required" };
  }
  if (turnstileToken === null) {
    return { ok: false, reason: "turnstile token is required" };
  }

  const normalizedCompany = company.trim();
  const normalizedName = name.trim();
  const normalizedEmail = email.trim();
  const normalizedMessage = message.trim();
  const normalizedTurnstileToken = turnstileToken.trim();

  if (normalizedCompany.length > 100) {
    return { ok: false, reason: "company is too long" };
  }
  if (normalizedName.length < 1 || normalizedName.length > 100) {
    return { ok: false, reason: "name is invalid" };
  }
  if (!isValidEmail(normalizedEmail) || normalizedEmail.length > 254) {
    return { ok: false, reason: "email is invalid" };
  }
  if (normalizedMessage.length < 10 || normalizedMessage.length > 5000) {
    return { ok: false, reason: "message is invalid" };
  }
  if (countUrls(normalizedMessage) >= 3) {
    return { ok: false, reason: "message contains too many urls" };
  }
  if (!(consent === true || consent === "on")) {
    return { ok: false, reason: "consent is required" };
  }
  if (!normalizedTurnstileToken) {
    return { ok: false, reason: "turnstile token is required" };
  }

  return {
    ok: true,
    values: {
      company: escapeHtml(normalizedCompany),
      name: escapeHtml(normalizedName),
      email: escapeHtml(normalizedEmail.toLowerCase()),
      message: escapeHtml(normalizedMessage),
      turnstileToken: normalizedTurnstileToken
    }
  };
}

function getMediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

function readOptionalString(value: unknown): string | null {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value !== "string") {
    return null;
  }
  return value;
}

function readRequiredString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return value;
}

function isRecord(value: unknown): value is RawPayload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function countUrls(value: string): number {
  return (value.match(/https?:\/\//gi) ?? []).length;
}

function escapeHtml(value: string): string {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  };

  return value.replace(/[&<>"']/g, (character) => replacements[character]);
}

async function verifyTurnstile(token: string, request: Request, env: Env): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) {
    console.error("TURNSTILE_SECRET_KEY is not configured.");
    return false;
  }

  const formData = new FormData();
  formData.append("secret", env.TURNSTILE_SECRET_KEY);
  formData.append("response", token);

  const remoteIp = request.headers.get("CF-Connecting-IP");
  if (remoteIp) {
    formData.append("remoteip", remoteIp);
  }

  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: formData
  });

  if (!response.ok) {
    console.error("Turnstile siteverify request failed:", response.status, await safeText(response));
    return false;
  }

  const result = (await response.json()) as {
    success?: boolean;
    "error-codes"?: string[];
  };

  if (result.success !== true) {
    console.error("Turnstile validation failed:", result["error-codes"] ?? []);
    return false;
  }

  return true;
}

async function saveContact(env: Env, values: ContactValues, createdAt: string): Promise<void> {
  if (!env.DB) {
    throw new Error("D1 DB binding is not configured.");
  }

  await env.DB.prepare(
    `INSERT INTO contacts (company, name, email, message, created_at)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(values.company || null, values.name, values.email, values.message, createdAt)
    .run();
}

async function sendNotification(
  env: Env,
  values: ContactValues,
  createdAt: string
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.CONTACT_TO_EMAIL || !env.CONTACT_FROM_EMAIL) {
    return;
  }

  const text = [
    "Webサイトから新しいお問い合わせが届きました。",
    "",
    `会社名: ${values.company || "未入力"}`,
    `名前: ${values.name}`,
    `メールアドレス: ${values.email}`,
    "",
    "問い合わせ内容:",
    values.message,
    "",
    `送信日時: ${createdAt}`
  ].join("\n");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: env.CONTACT_FROM_EMAIL,
      to: [env.CONTACT_TO_EMAIL],
      subject: "Webサイトからのお問い合わせ",
      text
    })
  });

  if (!response.ok) {
    console.error("Resend notification failed:", response.status, await safeText(response));
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

class RequestError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "RequestError";
    this.cause = cause;
  }
}
