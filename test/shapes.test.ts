// Field-by-field comparison of request and response shapes (step 4).
import { describe, expect, it } from "vitest";
import { describeDiff, describeDiffPlain, diffShapes, isEmptyDiff, parseFields, sameShape } from "../src/core/shapes.js";

describe("shapes", () => {
  it("reads TypeScript-style fields, including optional, nested and quoted ones", () => {
    const fields = parseFields('{ id: number; "first-name"?: string, tags: Array<{ id: number; label: string }>; meta: { a: 1 } }');
    expect([...fields!.keys()]).toEqual(["id", "first-name", "tags", "meta"]);
    expect(fields!.get("first-name")).toEqual({ type: "string", optional: true });
    expect(fields!.get("tags")!.type).toBe("Array<{ id: number; label: string }>");
  });

  it("treats none as no fields and gives up on what it cannot read", () => {
    expect(parseFields("none")!.size).toBe(0);
    expect(parseFields("string")).toBeNull();
    expect(parseFields("{ id number }")).toBeNull();
  });

  it("names removed, added and retyped fields", () => {
    const d = diffShapes("{ id: number; name: string; email: string }", "{ id: number; fullName: string; email: string | null; age?: number }")!;
    expect(describeDiff(d)).toBe("removed name; added fullName: string, age?: number; email: string → string | null");
    expect(describeDiffPlain(d)).toBe("removes name; adds fullName, age; changes the type of email");
  });

  it("finds no change when only spacing or order differ", () => {
    expect(isEmptyDiff(diffShapes("{ a: string; b: number }", "{b:number,a:string}")!)).toBe(true);
    expect(sameShape("{ a: string; }", "{a:string}")).toBe(true);
  });

  it("refuses to describe a change outside the fields as a field change", () => {
    expect(diffShapes("{ id: number }", "Array<{ id: number }>")).toBeNull();
    expect(diffShapes("{ id: number }", "{ id: number } | null")).toBeNull();
    expect(diffShapes("Array<{ name: string }>", "Array<{ fullName: string }>")).not.toBeNull();
    expect(diffShapes("none", "Array<{ id: number }>")).toBeNull();
    expect(describeDiff(diffShapes("none", "{ id: number }")!)).toBe("added id: number");
  });
});
