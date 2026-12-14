import { describe, expect, test } from "bun:test";
import { cuits } from "../../src/commands/cuits.ts";
import { loadStore } from "../../src/store.ts";
import { expectAxiError, jwt, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const JWT = jwt({ idusuario: 1 });
const LISTADO = {
  items: [
    { id: 11, cuit: "20123456789", razonsocial: "Ana Perez" },
    { id: 22, cuit: "30712345671", razonsocial: "Estudio SRL" },
  ],
};
const loggedIn = (extra: Partial<{ cuit: string; cached: boolean }> = {}) =>
  seed({
    default: "ana@x.com",
    accounts: {
      "ana@x.com": {
        jwt: JWT,
        cuits: extra.cached === false ? [] : [{ id: "11", cuit: "20123456789", nombre: "Ana Perez", jwtc: "cached" }],
        cuit: extra.cuit,
      },
      "bob@x.com": { jwt: "bob-jwt", cuits: [] },
    },
  });

test("wraps the cuit module", () => {
  expect(cuits.module).toBe("CUIT");
});

describe("list", () => {
  test("requires a logged-in account", async () => {
    await expectAxiError(cuits.run([], undefined), "AUTH_REQUIRED", "No SOS Contador account is logged in");
  });

  test("lists CUITs with the user token and refreshes the cache, keeping per-CUIT tokens", async () => {
    loggedIn({ cuit: "11" });
    const calls = mockApi({ "GET /cuit/listado": LISTADO });

    const out = (await cuits.run([], undefined)) as Record<string, unknown>;

    expect(calls).toEqual([{ method: "GET", path: "/cuit/listado", auth: `Bearer ${JWT}`, body: undefined }]);
    expect(out.count).toBe("2 CUITs");
    expect(out.cuits).toEqual([
      { cuit: "20123456789", nombre: "Ana Perez", active: "*", status: "" },
      { cuit: "30712345671", nombre: "Estudio SRL", active: "", status: "" },
    ]);
    expect(out.help).toEqual(["Run `sosc-axi cuits use <cuit>` to select the CUIT to work with"]);
    expect(loadStore().accounts["ana@x.com"]!.cuits).toEqual([
      { id: "11", cuit: "20123456789", nombre: "Ana Perez", jwtc: "cached" },
      { id: "22", cuit: "30712345671", nombre: "Estudio SRL" },
    ]);
  });

  test("rejects unknown flags", async () => {
    await expectAxiError(cuits.run(["--x"], undefined), "VALIDATION_ERROR", "unknown flag --x for `cuits`");
  });

  test("lists a disabled CUIT, clears its active selection and refuses to reselect it from cache", async () => {
    loggedIn({ cuit: "11" });
    const calls = mockApi({
      "GET /cuit/listado": { items: LISTADO.items.map((c) => ({ ...c, habilitado: c.id === 11 ? 0 : 1 })) },
    });

    const out = (await cuits.run([], undefined)) as Record<string, unknown>;

    expect(out.cuits).toEqual([
      { cuit: "20123456789", nombre: "Ana Perez", active: "", status: "disabled" },
      { cuit: "30712345671", nombre: "Estudio SRL", active: "", status: "" },
    ]);
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBeUndefined();
    expect(account.cuits[0]).toEqual({ id: "11", cuit: "20123456789", nombre: "Ana Perez", habilitado: 0 });

    await expectAxiError(
      cuits.run(["use", "20123456789"], undefined),
      "VALIDATION_ERROR",
      "CUIT 20123456789 is disabled for ana@x.com",
    );
    expect(calls.map((c) => c.path)).toEqual(["/cuit/listado"]);
  });

  test("tells the caller to fix CUIT status in SOS Contador when every CUIT is disabled", async () => {
    loggedIn();
    mockApi({ "GET /cuit/listado": { items: LISTADO.items.map((c) => ({ ...c, habilitado: 0 })) } });
    const out = (await cuits.run([], undefined)) as Record<string, unknown>;
    expect(out.help).toEqual([
      "All linked CUITs are disabled. Check their status in SOS Contador, then run `sosc-axi cuits`",
    ]);
  });

  test("--usuario lists another account", async () => {
    loggedIn();
    const calls = mockApi({ "GET /cuit/listado": LISTADO });
    const out = (await cuits.run(["--usuario", "bob@x.com"], undefined)) as Record<string, unknown>;
    expect(out.usuario).toBe("bob@x.com");
    expect(calls[0]!.auth).toBe("Bearer bob-jwt");
  });

  test("empty state", async () => {
    loggedIn();
    mockApi({ "GET /cuit/listado": { items: [] } });
    expect(await cuits.run([], undefined)).toEqual({ cuits: "0 CUITs available for ana@x.com" });
  });
});

describe("use", () => {
  const creds = (token = "jwtc-11") => ({ "GET /cuit/credentials/11": { jwt: token } });

  test("selects a cached CUIT by number, fetching its credentials with the user token", async () => {
    loggedIn();
    const calls = mockApi(creds());
    const out = (await cuits.run(["use", "20123456789"], undefined)) as Record<string, unknown>;
    expect(calls).toEqual([{ method: "GET", path: "/cuit/credentials/11", auth: `Bearer ${JWT}`, body: undefined }]);
    expect(out.cuit).toBe("20123456789 (Ana Perez) is now active for ana@x.com");
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBe("11");
    expect(account.cuits[0]!.jwtc).toBe("jwtc-11");
  });

  test("matches a formatted CUIT number", async () => {
    loggedIn();
    mockApi(creds());
    await cuits.run(["use", "20-12345678-9"], undefined);
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBe("11");
  });

  test("refetches the list when the CUIT is not cached", async () => {
    loggedIn({ cached: false });
    const calls = mockApi({ "GET /cuit/listado": LISTADO, ...creds() });
    await cuits.run(["use", "20123456789"], undefined);
    expect(calls.map((c) => [c.path, c.auth])).toEqual([
      ["/cuit/listado", `Bearer ${JWT}`],
      ["/cuit/credentials/11", `Bearer ${JWT}`],
    ]);
  });

  test("refuses a disabled CUIT found on refresh without replacing the active CUIT", async () => {
    loggedIn({ cuit: "11" });
    const calls = mockApi({
      "GET /cuit/listado": { items: [LISTADO.items[0], { ...LISTADO.items[1], habilitado: 0 }] },
    });

    await expectAxiError(
      cuits.run(["use", "30712345671"], undefined),
      "VALIDATION_ERROR",
      "CUIT 30712345671 is disabled for ana@x.com",
    );
    expect(calls.map((c) => c.path)).toEqual(["/cuit/listado"]);
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBe("11");
  });

  test("a refresh that finds the active CUIT disabled clears it even when the selection fails", async () => {
    loggedIn({ cuit: "11" });
    const calls = mockApi({ "GET /cuit/listado": { items: LISTADO.items.map((c) => ({ ...c, habilitado: 0 })) } });

    await expectAxiError(
      cuits.run(["use", "30712345671"], undefined),
      "VALIDATION_ERROR",
      "CUIT 30712345671 is disabled for ana@x.com",
    );
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBeUndefined();
    expect(account.cuits[0]!.jwtc).toBeUndefined();

    await expectAxiError(
      cuits.run(["use", "20123456789"], undefined),
      "VALIDATION_ERROR",
      "CUIT 20123456789 is disabled for ana@x.com",
    );
    expect(calls.map((c) => c.path)).toEqual(["/cuit/listado"]);
  });

  test("a failed selection keeps the cached CUITs and active session", async () => {
    loggedIn({ cuit: "11" });
    mockApi({ "GET /cuit/listado": { items: [] } });
    await expectAxiError(cuits.run(["use", "27999999999"], undefined), "NOT_FOUND");
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBe("11");
    expect(account.cuits).toEqual([{ id: "11", cuit: "20123456789", nombre: "Ana Perez", jwtc: "cached" }]);
  });

  test("a refresh does not restore an account logged out meanwhile", async () => {
    loggedIn({ cuit: "11" });
    mockApi({
      "GET /cuit/listado": () => {
        const store = loadStore();
        delete store.accounts["ana@x.com"];
        seed(store);
        return { items: LISTADO.items.map((c) => ({ ...c, habilitado: 0 })) };
      },
    });
    await expectAxiError(cuits.run(["use", "30712345671"], undefined), "VALIDATION_ERROR", "is disabled");
    expect(loadStore().accounts["ana@x.com"]).toBeUndefined();
  });

  test("a refresh on cache miss keeps the tokens of other enabled CUITs", async () => {
    loggedIn({ cuit: "11" });
    mockApi({ "GET /cuit/listado": LISTADO, "GET /cuit/credentials/22": { jwt: "jwtc-22" } });
    await cuits.run(["use", "30712345671"], undefined);
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBe("22");
    expect(account.cuits.map((c) => c.jwtc)).toEqual(["cached", "jwtc-22"]);
  });

  test("--usuario selects for another account, CUIT without a name", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /cuit/listado": { items: [{ id: 22, cuit: "30712345671" }] },
      "GET /cuit/credentials/22": { jwt: "jwtc-22" },
    });
    const out = (await cuits.run(["use", "30712345671", "--usuario", "bob@x.com"], undefined)) as Record<
      string,
      unknown
    >;
    expect(out.cuit).toBe("30712345671 is now active for bob@x.com");
    expect(calls.map((c) => c.auth)).toEqual(["Bearer bob-jwt", "Bearer bob-jwt"]);
    expect(loadStore().accounts["bob@x.com"]!.cuit).toBe("22");
  });

  test("rejects unknown flags", async () => {
    await expectAxiError(cuits.run(["use", "--x"], undefined), "VALIDATION_ERROR", "unknown flag --x for `cuits use`");
  });

  test("re-selecting the active CUIT refreshes its credentials", async () => {
    loggedIn({ cuit: "11" });
    mockApi(creds("fresh"));
    const out = (await cuits.run(["use", "20123456789"], undefined)) as Record<string, unknown>;
    expect(out.cuit).toContain("is already active, credentials refreshed");
    expect(loadStore().accounts["ana@x.com"]!.cuits[0]!.jwtc).toBe("fresh");
  });

  test("unknown CUIT is NOT_FOUND", async () => {
    loggedIn();
    mockApi({ "GET /cuit/listado": LISTADO });
    const e = await expectAxiError(
      cuits.run(["use", "27999999999"], undefined),
      "NOT_FOUND",
      "CUIT 27999999999 is not available for ana@x.com",
    );
    expect(e.suggestions).toEqual(["Run `sosc-axi cuits` to list the CUITs this account can use"]);
  });

  test("the internal id is not accepted", async () => {
    loggedIn();
    await expectAxiError(cuits.run(["use", "11"], undefined), "VALIDATION_ERROR", "11 digits");
  });

  test("missing credentials token is an API_ERROR", async () => {
    loggedIn();
    mockApi({ "GET /cuit/credentials/11": {} });
    await expectAxiError(cuits.run(["use", "20123456789"], undefined), "API_ERROR");
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBeUndefined();
  });

  test("requires a CUIT", async () => {
    const e = await expectAxiError(
      cuits.run(["use"], undefined),
      "VALIDATION_ERROR",
      "CUIT number (11 digits) is required",
    );
    expect(e.suggestions).toEqual(["sosc-axi cuits use 20123456789"]);
  });
});

describe.each([
  ["sct", "/cuit/sct", "SCT"],
  ["ccma", "/cuit/ccma", "CCMA"],
])("%s", (sub, path, label) => {
  const active = () =>
    seed({
      default: "ana@x.com",
      accounts: { "ana@x.com": { jwt: JWT, cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
    });

  test("shows the AFIP summary of the active CUIT with its token, prefix stripped", async () => {
    active();
    const calls = mockApi({
      [`GET ${path}`]: {
        [`${sub}_fechadecalculo`]: "2026-10-22T03:00:00.000Z",
        [`${sub}_totaldeuda`]: 14961210.85,
        [`${sub}_enviar`]: null,
      },
    });
    expect(await cuits.run([sub], undefined)).toEqual({
      cuit: "20123456789",
      [sub]: { fechadecalculo: "2026-10-22", totaldeuda: "14961210.85", enviar: "" },
    });
    expect(calls).toEqual([{ method: "GET", path, auth: "Bearer jwtc-11", body: undefined }]);
  });

  test("never calculated", async () => {
    active();
    mockApi({ [`GET ${path}`]: { [`${sub}_fechadecalculo`]: null, [`${sub}_rango`]: 0, [`${sub}_x`]: "" } });
    expect(await cuits.run([sub], undefined)).toEqual({
      [sub]: `no ${label} data calculated for 20123456789`,
    });
  });

  test("takes no extra flags", async () => {
    active();
    await expectAxiError(
      cuits.run([sub, "--pagina", "2"], undefined),
      "VALIDATION_ERROR",
      `unknown flag --pagina for \`cuits ${sub}\``,
    );
  });

  test("--usuario reads another account", async () => {
    seed({
      default: "ana@x.com",
      accounts: {
        "ana@x.com": { jwt: JWT, cuits: [] },
        "bob@x.com": { jwt: "b", cuit: "22", cuits: [{ id: "22", cuit: "30712345671", jwtc: "jwtc-22" }] },
      },
    });
    const calls = mockApi({ [`GET ${path}`]: {} });
    expect(await cuits.run([sub, "--usuario", "bob@x.com"], undefined)).toEqual({
      [sub]: `no ${label} data calculated for 30712345671`,
    });
    expect(calls[0]!.auth).toBe("Bearer jwtc-22");
  });
});
