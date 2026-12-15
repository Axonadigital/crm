import { describe, expect, it, vi } from "vitest";
import {
  findFirstCompanyContact,
  type ContactClient,
} from "./companyContact.ts";

function fakeClient(result: {
  data: Record<string, unknown> | null;
  error: { message: string } | null;
}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const query = {
    eq: (...args: unknown[]) => (calls.push(["eq", ...args]), query),
    order: (...args: unknown[]) => (calls.push(["order", ...args]), query),
    limit: (...args: unknown[]) => (calls.push(["limit", ...args]), query),
    maybeSingle: () => Promise.resolve(result),
  };
  const client: ContactClient = {
    from: (table: string) => {
      calls.push(["from", table]);
      return {
        select: (cols: string) => (calls.push(["select", cols]), query),
      };
    },
  };
  return { client, calls };
}

describe("findFirstCompanyContact", () => {
  it("sorterar på first_seen (finns) och aldrig på created_at (finns inte)", async () => {
    const { client, calls } = fakeClient({ data: { id: 7 }, error: null });
    await expect(findFirstCompanyContact(client, 42)).resolves.toEqual({
      id: 7,
    });
    const orders = calls.filter((c) => c[0] === "order").map((c) => c[1]);
    expect(orders).toEqual(["first_seen", "id"]);
    expect(orders).not.toContain("created_at");
    expect(calls).toContainEqual(["eq", "company_id", 42]);
    expect(calls).toContainEqual(["limit", 1]);
  });

  it("returnerar null och loggar när frågan felar", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({
      data: null,
      error: { message: "column contacts.created_at does not exist" },
    });
    await expect(findFirstCompanyContact(client, 1)).resolves.toBeNull();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("returnerar null när kunden saknar kontakter", async () => {
    const { client } = fakeClient({ data: null, error: null });
    await expect(findFirstCompanyContact(client, 1)).resolves.toBeNull();
  });
});
