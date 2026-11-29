import { describe, expect, it } from "vitest";
import {
  bridgeMutationBodyError,
  bridgeQuery,
  bridgeResourceAllowed,
} from "./bridge-policy";
import { DEFAULT_STUDY_PLANNER_SETTINGS } from "../../../packages/core/src/study-planner.js";

describe("study planner web boundary", () => {
  it("only permits authenticated owner actions for one Ecosystem installation", () => {
    const base = "ecosystem/99bade1d-d864-40a7-9377-aaebb1649d04";
    expect(bridgeResourceAllowed(base + "/grant", "POST")).toBe(true);
    expect(bridgeResourceAllowed(base + "/summary", "GET")).toBe(true);
    expect(bridgeResourceAllowed(base + "/grant", "GET")).toBe(false);
    expect(bridgeResourceAllowed(base + "/events", "POST")).toBe(false);
    expect(
      bridgeQuery(new URLSearchParams("date=2030-01-01"), base + "/grant"),
    ).toBeNull();
    expect(
      bridgeMutationBodyError(base + "/grant", { confirm: true }),
    ).toBeNull();
    expect(
      bridgeMutationBodyError(base + "/grant", {
        confirm: true,
        userId: "other",
      }),
    ).toBeTruthy();
  });
  it("allows only the planner methods and explicit credential lifecycle", () => {
    for (const method of ["GET", "PUT"])
      expect(bridgeResourceAllowed("study/planner", method)).toBe(true);
    for (const method of ["POST", "PATCH", "DELETE"])
      expect(bridgeResourceAllowed("study/planner", method)).toBe(false);
    for (const method of ["POST", "DELETE"])
      expect(bridgeResourceAllowed("study/planner/connection", method)).toBe(
        true,
      );
    for (const method of ["GET", "PUT", "PATCH"])
      expect(bridgeResourceAllowed("study/planner/connection", method)).toBe(
        false,
      );
    expect(bridgeResourceAllowed("study/planner/owner", "GET")).toBe(false);
    expect(bridgeResourceAllowed("integrations/agata/study-plan", "GET")).toBe(
      false,
    );
  });
  it("refuses identity, date and arbitrary destination queries", () => {
    for (const path of ["study/planner", "study/planner/connection"]) {
      expect(bridgeQuery(new URLSearchParams(), path)).toBe("");
      for (const query of [
        "userId=other",
        "date=2026-11-28",
        "url=https://other.example",
      ])
        expect(bridgeQuery(new URLSearchParams(query), path)).toBeNull();
    }
  });
  it("requires revision checking and the same bounded settings as the backend", () => {
    const input = {
      action: "settings",
      expectedRevision: 2,
      settings: DEFAULT_STUDY_PLANNER_SETTINGS,
    };
    expect(bridgeMutationBodyError("study/planner", input)).toBeNull();
    for (const invalid of [
      { ...input, userId: "other" },
      { ...input, expectedRevision: -1 },
      { ...input, expectedRevision: undefined },
      { ...input, settings: { ...input.settings, horizonDays: 500 } },
      { ...input, action: "send_message" },
      { ...input, done: true },
    ])
      expect(bridgeMutationBodyError("study/planner", invalid)).toBe(
        "invalid_study_planner_input",
      );
  });
  it("does not accept token scopes, owner or destination from the browser", () => {
    expect(bridgeMutationBodyError("study/planner/connection", {})).toBeNull();
    for (const invalid of [
      { owner: "another" },
      { scope: "admin" },
      { url: "https://example.com" },
      null,
      [],
    ])
      expect(bridgeMutationBodyError("study/planner/connection", invalid)).toBe(
        "invalid_study_planner_input",
      );
  });
});
