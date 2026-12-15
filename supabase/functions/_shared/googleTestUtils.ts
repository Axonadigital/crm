/**
 * Testhjälp: en påhittad tjänstekontonyckel (genereras i minnet vid varje
 * körning, finns aldrig på disk) och en fetch-attrapp som svarar som Google.
 */

export async function makeFakeServiceAccountJson(
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", keyPair.privateKey),
  );
  let binary = "";
  for (const byte of pkcs8) binary += String.fromCharCode(byte);
  const body = btoa(binary).replace(/(.{64})/g, "$1\n");
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
  return JSON.stringify({
    type: "service_account",
    client_email: "crm-test@test-project.iam.gserviceaccount.com",
    private_key: pem,
    token_uri: "https://oauth2.googleapis.com/token",
    ...overrides,
  });
}

export type RecordedCall = {
  url: string;
  method: string;
  body: string | null;
  authorization: string | null;
};

type Route = {
  match: (url: string, method: string) => boolean;
  respond: (call: RecordedCall) => Response | Promise<Response>;
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fetch-attrapp: första matchande rutt svarar, annars 599 (okänt anrop). */
export function fakeGoogle(routes: Route[]) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body =
      init?.body == null
        ? null
        : init.body instanceof URLSearchParams
          ? init.body.toString()
          : String(init.body);
    const call = {
      url,
      method,
      body,
      authorization: headers.get("Authorization"),
    };
    calls.push(call);
    const route = routes.find((r) => r.match(url, method));
    if (!route)
      return json({ error: { message: `unexpected ${method} ${url}` } }, 599);
    return route.respond(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export const tokenOk: Route = {
  match: (url) => url.startsWith("https://oauth2.googleapis.com/token"),
  respond: () =>
    json({ access_token: "ya29.fake-access-token", expires_in: 3600 }),
};
