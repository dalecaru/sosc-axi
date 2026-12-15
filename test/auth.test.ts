import { describe, expect, test } from "bun:test";
import { activeCuit, cuitRows, readCuits, resolveAccount, token } from "../src/auth.ts";
import { loadStore } from "../src/store.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "./helpers.ts";

useSandbox();

describe("resolveAccount", () => {
  const store = {
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "a", cuits: [] }, "bob@x.com": { jwt: "b", cuits: [] } },
  };

  test("uses --usuario, else the default", () => {
    expect(resolveAccount(store)[0]).toBe("ana@x.com");
    expect(resolveAccount(store, "bob@x.com")).toEqual(["bob@x.com", { jwt: "b", cuits: [] }]);
  });

  test("nobody logged in", () => {
    expect(() => resolveAccount({ accounts: {} })).toThrow(
      expect.objectContaining({ code: "AUTH_REQUIRED", message: "No SOS Contador account is logged in" }),
    );
  });

  test("named account not logged in suggests logging it in", () => {
    expect(() => resolveAccount(store, "zoe@x.com")).toThrow(
      expect.objectContaining({
        code: "AUTH_REQUIRED",
        suggestions: [
          "Ask the user to run `sosc-axi login --usuario zoe@x.com` in their own terminal (it prompts for the password)",
        ],
      }),
    );
  });
});

test("reads CUIT entries, normalizing formatted CUITs and preserving disabled status", () => {
  expect(
    readCuits([
      { id: 1, cuit: "20-12345678-9", razonsocial: " Ana ", habilitado: 1 },
      { id: 2, cuit: "30712345671", razonsocial: null, habilitado: 0 },
    ]),
  ).toEqual([
    { id: "1", cuit: "20123456789", nombre: "Ana", habilitado: 1 },
    { id: "2", cuit: "30712345671", nombre: undefined, habilitado: 0 },
  ]);
});

describe("token", () => {
  test("first non-empty string key wins, bearer prefix stripped", () => {
    expect(token({ jwt: "", token: "Bearer abc" }, ["jwt", "token"])).toBe("abc");
    expect(token({ jwt: "bearer  abc" }, ["jwt"])).toBe("abc");
    expect(token({ jwt: "abc bearer x" }, ["jwt"])).toBe("abc bearer x");
  });

  test("missing or non-object payload", () => {
    expect(token({ jwt: 1 }, ["jwt"])).toBeUndefined();
    expect(token("jwt", ["jwt"])).toBeUndefined();
    expect(token(null, ["jwt"])).toBeUndefined();
  });
});

test("cuitRows marks the active CUIT", () => {
  expect(
    cuitRows(
      [
        { id: "1", cuit: "20123456789" },
        { id: "2", cuit: "30712345671", nombre: "SRL" },
      ],
      "2",
    ),
  ).toEqual([
    { cuit: "20123456789", nombre: "", active: "", status: "" },
    { cuit: "30712345671", nombre: "SRL", active: "*", status: "" },
  ]);
});

describe("activeCuit", () => {
  const store = (jwtc?: string, cuit = "11") => ({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "user-jwt", cuit, cuits: [{ id: "11", cuit: "20123456789", jwtc }] } },
  });

  test("returns the cached per-CUIT token without calling the API", async () => {
    const calls = mockApi({});
    expect(await activeCuit(store("cached"))).toEqual(["ana@x.com", expect.objectContaining({ id: "11" }), "cached"]);
    expect(calls).toEqual([]);
  });

  test("fetches and stores missing credentials with the user token", async () => {
    const s = store();
    seed(s);
    const calls = mockApi({ "GET /cuit/credentials/11": { jwt: "fresh" } });
    expect((await activeCuit(s))[2]).toBe("fresh");
    expect(calls[0]!.auth).toBe("Bearer user-jwt");
    expect(loadStore().accounts["ana@x.com"]!.cuits[0]!.jwtc).toBe("fresh");
  });

  test.each([
    [{ jwtc: "a", jwt: "b", token: "c" }, "a"],
    [{ jwt: "b", token: "c" }, "b"],
    [{ token: "c" }, "c"],
  ])("credentials token is read from jwtc, then jwt, then token (%p)", async (res, expected) => {
    mockApi({ "GET /cuit/credentials/11": res });
    expect((await activeCuit(store()))[2]).toBe(expected);
  });

  test("no credentials in the response", async () => {
    mockApi({ "GET /cuit/credentials/11": {} });
    await expectAxiError(activeCuit(store()), "API_ERROR", "no credentials for CUIT 20123456789");
  });

  test("no active CUIT points at cuits use", async () => {
    const e = await expectAxiError(activeCuit(store("x", "")), "VALIDATION_ERROR", "No active CUIT for ana@x.com");
    expect(e.suggestions[0]).toContain("sosc-axi cuits use");
  });
});
