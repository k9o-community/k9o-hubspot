import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const HTTP = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const FORBIDDEN = new Set(["then", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__", "toJSON"]);
const NAME = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;

const spec = Bun.YAML.parse(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, Record<string, unknown>>>;
};

const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([m]) => HTTP.includes(m))
    .map(([method, op]) => ({ where: `${method.toUpperCase()} ${path}`, op })),
);

describe("openapi.yaml: x-k9o-method", () => {
  test("the spec has operations", () => {
    expect(operations.length).toBeGreaterThan(0);
  });

  test("every operation declares a valid x-k9o-method", () => {
    for (const { where, op } of operations) {
      const name = op["x-k9o-method"];
      expect([where, typeof name]).toEqual([where, "string"]);
      expect([where, NAME.test(name as string)]).toEqual([where, true]);
      const [group, verb] = (name as string).split(".");
      expect([where, FORBIDDEN.has(group!) || FORBIDDEN.has(verb!)]).toEqual([where, false]);
    }
  });

  test("no two operations share a name", () => {
    const names = operations.map((o) => o.op["x-k9o-method"]);
    expect(new Set(names).size).toBe(names.length);
  });
});
