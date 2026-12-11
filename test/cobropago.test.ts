import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cobropago, problems, writeHelp } from "../src/cobropago.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "./helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

const cobros = cobropago("cobros");
const pagos = cobropago("pagos");
const run = (args: string[]) => cobros(args) as Promise<Record<string, unknown>>;

const COBRO = {
  fecha: "2026-12-11",
  idclipro: "60620028",
  idcuenta: "14389570",
  idcentrocosto: 51106,
  memo: "",
  referencia: "sosc-axi test",
  imputaciones: [
    { fv: "1.50", cuid: "14389570" },
    { fv: 2, cuid: 14389571 },
  ],
};

/** /pago/detalle of a cobro: the fondo rows are on debe. */
const PAGO_DETALLE = {
  cabecera: {
    id: 983287243,
    fecha: "2026-11-24T03:00:00.000Z",
    idclipro: 60620028,
    clipro: "METODIA S.R.L.",
    idtipo_operacion: 12,
    letra: "R",
    numero: 4913,
    idcuenta: 14389570,
    idprovinciaiibb: null,
    idcentrocosto: 208659,
    memo: "",
    referencia: null,
  },
  imputaciones: [{ identificador: "cobro", montodebe: 667087.96, montohaber: 0, idcuenta: 14389570 }],
};

const asiento = (op: number, fechabaja: string | null = null) => ({ cabecera: { idtipo_operacion: op, fechabaja } });

const file = (body: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "cobro-")), "cobro.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};

test("help names the party and the noun", () => {
  expect(writeHelp("cobros")).toContain("sosc-axi clientes");
  expect(writeHelp("pagos")).toContain("pago.json");
});

test("lists through the listado", async () => {
  loggedIn();
  const calls = mockApi({ "GET /pago/listado/mes?pagina=1&registros=50": { items: [] } });
  expect(await pagos([])).toEqual({ pagos: "0 pagos in mes" });
  expect(calls).toHaveLength(1);
});

describe("view", () => {
  test("without --body reads /pago/detalle, and the asiento for the deleted date", async () => {
    loggedIn();
    mockApi({ "GET /pago/detalle/983287243": PAGO_DETALLE, "GET /asiento/detalle/983287243": asiento(12) });
    const out = await run(["view", "983287243"]);
    expect(out.cliente).toBe("METODIA S.R.L.");
    expect(out.deleted).toBeUndefined();
  });

  test("a deleted one says so", async () => {
    loggedIn();
    mockApi({
      "GET /pago/detalle/5": { cabecera: { id: 5 } },
      "GET /asiento/detalle/5": asiento(14, "2026-12-11T04:31:00.000Z"),
    });
    expect(((await pagos(["view", "5"])) as Record<string, unknown>).deleted).toBe("2026-12-11");
  });

  test("--body prints the detalle as the PUT body, which passes validation", async () => {
    loggedIn();
    mockApi({ "GET /pago/detalle/983287243": PAGO_DETALLE });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await cobros(["view", "983287243", "--body"])).toBe("");
    const body = JSON.parse(String(stdout.mock.calls[0]![0]));
    stdout.mockRestore();
    expect(body).toEqual({
      fecha: "2026-11-24",
      idclipro: "60620028",
      idcuenta: "14389570",
      idcentrocosto: "208659",
      memo: "",
      referencia: "",
      imputaciones: [{ fv: 667087.96, cuid: "14389570" }],
    });
    expect(problems(body)).toEqual([]);
  });

  test("--body of a pago takes the haber side and keeps memo and referencia as stored", async () => {
    loggedIn();
    mockApi({
      "GET /pago/detalle/5": {
        cabecera: { memo: " nota\n", referencia: "ref " },
        imputaciones: [{ montodebe: 3, montohaber: 10.5, idcuenta: 1 }],
      },
    });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await pagos(["view", "5", "--body"]);
    const body = JSON.parse(String(stdout.mock.calls[0]![0]));
    stdout.mockRestore();
    expect(body.imputaciones).toEqual([{ fv: 10.5, cuid: "1" }]);
    expect([body.memo, body.referencia]).toEqual([" nota\n", "ref "]);
  });

  test("--body of an unknown id is NOT_FOUND; other errors pass through", async () => {
    loggedIn();
    mockApi({
      "GET /pago/detalle/1": { error: "Error: Imposible cargar detalles del cobro/pago" },
      "GET /pago/detalle/2": { error: "Error: boom" },
      "GET /pago/detalle/3": null,
    });
    await expectAxiError(run(["view", "1", "--body"]), "NOT_FOUND", "cobro 1 not found");
    await expectAxiError(run(["view", "2", "--body"]), "API_ERROR", "boom");
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await run(["view", "3", "--body"]);
    stdout.mockRestore();
  });
});

describe("validation", () => {
  test("accepts the minimal body", () => {
    expect(problems(COBRO)).toEqual([]);
    expect(problems({ ...COBRO, idprovinciaiibb: 19, memo: undefined, referencia: undefined })).toEqual([]);
  });

  test.each([
    [{ fecha: "2026-02-30" }, "fecha must be AAAA-MM-DD"],
    [{ idclipro: undefined }, "idclipro must be a numeric id"],
    [{ idcuenta: "x" }, "idcuenta must be a numeric id"],
    [{ idcentrocosto: null }, "idcentrocosto must be a numeric id"],
    [{ idprovinciaiibb: "CABA" }, "idprovinciaiibb must be a numeric id"],
    [{ memo: 1 }, "memo must be a string"],
    [{ referencia: [] }, "referencia must be a string"],
    [{ imputaciones: [] }, "imputaciones must be a non-empty array"],
    [{ imputaciones: "x" }, "imputaciones must be a non-empty array"],
    [{ imputaciones: [1] }, "imputaciones[0] must be an object"],
    [{ imputaciones: [{ fv: 1 }] }, "imputaciones[0].cuid must be a cuenta id"],
    [{ imputaciones: [{ fv: 0, cuid: 1 }] }, "imputaciones[0].fv must be a positive amount"],
    [{ imputaciones: [{ fv: "-1", cuid: 1 }] }, "imputaciones[0].fv must be a positive amount"],
    [{ imputaciones: [{ fv: 1.005, cuid: 1 }] }, "imputaciones[0].fv must have at most 2 decimals"],
    [{ x: Number.POSITIVE_INFINITY }, "numbers out of range: x"],
  ])("rejects %j", (patch, message) => {
    expect(problems({ ...COBRO, ...patch }).join("; ")).toContain(message);
  });
});

describe("create", () => {
  test("PUTs the cobro and reports the new id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /cobro": { id: 7 } });
    expect(await run(["create", "--file", file(COBRO)])).toEqual({
      cobro: "created 7",
      help: ["Run `sosc-axi cobros view 7` to check it"],
    });
    expect(calls[0]).toMatchObject({ method: "PUT", auth: "Bearer jwtc-11", body: COBRO });
  });

  test("--dry-run validates and sends nothing", async () => {
    const calls = mockApi({});
    expect(await run(["create", "--file", file(COBRO), "--dry-run"])).toEqual({
      request: "PUT /cobro (dry run, nothing sent)",
      body: COBRO,
    });
    await expectAxiError(run(["create", "--file", file({})]), "VALIDATION_ERROR", "invalid cobro: fecha");
    await expectAxiError(run(["create"]), "VALIDATION_ERROR", "--file is required");
    expect(calls).toEqual([]);
  });

  test("a pago PUTs /pago", async () => {
    loggedIn();
    mockApi({ "PUT /pago": { id: "8" } });
    expect((await (pagos(["create", "--file", file(COBRO)]) as Promise<Record<string, unknown>>)).pago).toBe(
      "created 8",
    );
  });
});

describe("update and delete", () => {
  test("update PUTs the whole cobro after checking it is one", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(12), "PUT /cobro/5": { ok: true } });
    expect((await run(["update", "5", "--file", file(COBRO)])).cobro).toBe("updated 5");
    expect(calls[1]).toMatchObject({ method: "PUT", body: COBRO });
  });

  test("update validates, and --dry-run sends nothing", async () => {
    const calls = mockApi({});
    await expectAxiError(run(["update", "5", "--file", file({ ...COBRO, fecha: "" })]), "VALIDATION_ERROR", "fecha");
    expect(await run(["update", "5", "--file", file(COBRO), "--dry-run"])).toEqual({
      request: "PUT /cobro/5 (dry run, nothing sent)",
      body: COBRO,
    });
    expect(calls).toEqual([]);
  });

  test("delete needs --yes", async () => {
    const calls = mockApi({});
    const e = await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    expect(e.suggestions).toContain("sosc-axi cobros delete 5 --yes");
    expect(calls).toEqual([]);
  });

  test("delete --yes DELETEs a pago", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(14), "DELETE /pago/5": { ok: true } });
    expect(await pagos(["delete", "5", "--yes"])).toEqual({ pago: "deleted 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });

  test.each([
    ["update", "--file"],
    ["delete", "--yes"],
  ])("%s refuses ids of another kind", async (sub, flag) => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(14), "GET /asiento/detalle/6": {} });
    const args = flag === "--file" ? [flag, file(COBRO)] : [flag];
    await expectAxiError(run([sub, "5", ...args]), "VALIDATION_ERROR", "5 is not a cobro (idtipo_operacion 14)");
    await expectAxiError(run([sub, "6", ...args]), "VALIDATION_ERROR", "idtipo_operacion unknown");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  test("a deleted cobro: delete is a no-op, update refuses", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(12, "2026-12-11T04:09:48.243Z") });
    expect(await run(["delete", "5", "--yes"])).toEqual({ cobro: "5 already deleted (no-op)" });
    await expectAxiError(run(["update", "5", "--file", file(COBRO)]), "VALIDATION_ERROR", "cobro 5 is deleted");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  test("an unknown id is NOT_FOUND", async () => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/1": { error: "Error: Imposible cargar detalles del asiento" } });
    await expectAxiError(pagos(["delete", "1", "--yes"]), "NOT_FOUND", "pago 1 not found");
  });

  test.each([
    ["update", []],
    ["delete", []],
    ["view", ["--body"]],
  ] as [string, string[]][])("%s needs a numeric id", async (sub, flags) => {
    const e = await expectAxiError(run([sub, "x", ...flags]), "VALIDATION_ERROR", "numeric cobros id");
    expect(e.suggestions).toContain(`sosc-axi cobros ${sub} <id>`);
  });
});
