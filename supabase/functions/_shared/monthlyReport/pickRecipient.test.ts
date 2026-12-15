import { describe, expect, it } from "vitest";
import { pickRecipient } from "./pickRecipient.ts";

describe("pickRecipient", () => {
  it("väljer äldsta kontakten med Work-mejl", () => {
    expect(
      pickRecipient([
        {
          id: 2,
          first_name: "Ny",
          first_seen: "2026-09-01T00:00:00Z",
          email_jsonb: [{ email: "ny@exempel.se", type: "Work" }],
        },
        {
          id: 1,
          first_name: "Anna",
          last_name: "Andersson",
          first_seen: "2026-03-01T00:00:00Z",
          email_jsonb: [{ email: "anna@exempel.se", type: "Work" }],
        },
      ]),
    ).toEqual({ email: "anna@exempel.se", name: "Anna Andersson" });
  });

  it("föredrar Work framför äldre privat mejl", () => {
    expect(
      pickRecipient([
        {
          id: 1,
          first_seen: "2026-01-01T00:00:00Z",
          first_name: "Privat",
          email_jsonb: [{ email: "privat@exempel.se", type: "Home" }],
        },
        {
          id: 2,
          first_seen: "2026-02-01T00:00:00Z",
          first_name: "Jobb",
          email_jsonb: [{ email: "jobb@exempel.se", type: "Work" }],
        },
      ]).email,
    ).toBe("jobb@exempel.se");
  });

  it("faller tillbaka på första giltiga mejlet och hoppar över trasiga", () => {
    expect(
      pickRecipient([
        { id: 1, email_jsonb: [{ email: "inte-ett-mejl", type: "Work" }] },
        { id: 2, email_jsonb: [{ email: " per@exempel.se ", type: "Other" }] },
      ]).email,
    ).toBe("per@exempel.se");
  });

  it("returnerar null när ingen kontakt har mejl", () => {
    expect(pickRecipient([{ id: 1, first_name: "X" }])).toEqual({
      email: null,
      name: null,
    });
    expect(pickRecipient(null)).toEqual({ email: null, name: null });
  });
});
