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
  numero: 4913,
  imputaciones: [
    { fv: "1.50", cuid: "14389570" },
    { fv: 2, cuid: 14389571 },
  ],
};

/** /cobro/detalle: the fondo rows are on debe. */
const COBRO_DETALLE = {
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
    referencia: "read-only",
  },
  imputaciones: [{ identificador: "cobro", montodebe: 667087.96, montohaber: 0, idcuenta: 14389570 }],
};

const asiento = (op: number, fechabaja: string | null = null) => ({ cabecera: { idtipo_operacion: op, fechabaja } });

const file = (body: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "cobro-")), "cobro.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};

test.each([
  ["cobros", "venta", "cliente"],
  ["pagos", "compra", "proveedor"],
] as const)("%s help explains create links and what update replaces", (command, document, party) => {
  const help = writeHelp(command);
  expect(help).toContain(`idcomprobante (create only): internal ID of an active ${document} for the same ${party}`);
  expect(help).toContain("Both create and update require a non-empty imputaciones list");
  expect(help).toContain("it replaces all previous rows");
  expect(help).not.toContain("referencia");
});

test("lists through the listado", async () => {
  loggedIn();
  const calls = mockApi({ "GET /pago/listado/mes?pagina=1&registros=50": { items: [] } });
  expect(await pagos([])).toEqual({ pagos: "0 pagos in mes" });
  expect(calls).toHaveLength(1);
});

describe("view", () => {
  test("without --body reads /cobro/detalle, and the asiento for the deleted date", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /cobro/detalle/5": {
        cabecera: { id: 5, clipro: "Cliente S.A." },
        imputaciones: [
          { identificador: "cheque_3ros", cuenta: "Valores a depositar", montodebe: 1000, montohaber: 0 },
          { identificador: "cliente", cuenta: "Deudores por ventas", montodebe: 0, montohaber: 1000 },
        ],
      },
      "GET /asiento/detalle/5": asiento(12, "2026-12-11T04:31:00.000Z"),
    });
    const out = await run(["view", "5"]);
    expect(out.cliente).toBe("Cliente S.A.");
    expect((out.imputaciones as { concepto: string }[]).map((i) => i.concepto)).toEqual(["cheque_3ros", "cliente"]);
    expect(out.deleted).toBe("2026-12-11");
    expect(calls.map((c) => c.path)).toEqual(["/cobro/detalle/5", "/asiento/detalle/5"]);
  });

  test("a deleted one says so", async () => {
    loggedIn();
    mockApi({
      "GET /pago/detalle/5": { cabecera: { id: 5 } },
      "GET /asiento/detalle/5": asiento(14, "2026-12-11T04:31:00.000Z"),
    });
    expect(((await pagos(["view", "5"])) as Record<string, unknown>).deleted).toBe("2026-12-11");
  });

  test("--body exports integer IDs that update sends unchanged", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /cobro/detalle/983287243": COBRO_DETALLE,
      "GET /asiento/detalle/983287243": asiento(12),
      "PUT /cobro/983287243": { id: 983287243 },
    });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await cobros(["view", "983287243", "--body"])).toBe("");
    const body = JSON.parse(String(stdout.mock.calls[0]![0]));
    stdout.mockRestore();
    expect(body).toEqual({
      fecha: "2026-11-24",
      idclipro: 60620028,
      idcuenta: 14389570,
      idcentrocosto: 208659,
      memo: "",
      numero: 4913,
      imputaciones: [{ fv: 667087.96, cuid: 14389570 }],
    });
    await cobros(["update", "983287243", "--file", file(body)]);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body });
  });

  test("--body of a pago takes the haber side and omits fields missing from detail", async () => {
    loggedIn();
    mockApi({
      "GET /pago/detalle/5": {
        cabecera: { memo: " nota\n", referencia: "ref ", idprovinciaiibb: "19" },
        imputaciones: [{ montodebe: 3, montohaber: 10.5, idcuenta: null }],
      },
    });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await pagos(["view", "5", "--body"]);
    const body = JSON.parse(String(stdout.mock.calls[0]![0]));
    stdout.mockRestore();
    expect(body).toEqual({ memo: " nota\n", idprovinciaiibb: 19, imputaciones: [{ fv: 10.5 }] });
    expect(problems(body)).toEqual([]);
  });

  test("--body of an unknown id is NOT_FOUND; other errors pass through", async () => {
    loggedIn();
    mockApi({
      "GET /cobro/detalle/1": { error: "Error: Imposible cargar detalles del cobro/pago" },
      "GET /cobro/detalle/2": { error: "Error: boom" },
      "GET /cobro/detalle/3": null,
    });
    await expectAxiError(run(["view", "1", "--body"]), "NOT_FOUND", "cobro 1 not found");
    await expectAxiError(run(["view", "2", "--body"]), "API_ERROR", "boom");
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await run(["view", "3", "--body"]);
    stdout.mockRestore();
  });
});

describe("validation", () => {
  test.each([
    [{ fecha: "2026-02-30" }, "fecha must be AAAA-MM-DD"],
    [{ idcuenta: "x" }, "idcuenta must be a numeric id"],
    [{ idcentrocosto: "x" }, "idcentrocosto must be a numeric id"],
    [{ idprovinciaiibb: "CABA" }, "idprovinciaiibb must be a numeric id"],
    [{ memo: 1 }, "memo must be a string"],
    [{ idcomprobante: "x" }, "idcomprobante must be a numeric id"],
    [{ numero: 1.5 }, "numero must be an integer"],
    [{ uniqueid: 1 }, "uniqueid must be a string"],
    [{ imputaciones: "x" }, "imputaciones must be a non-empty array"],
    [{ imputaciones: [1] }, "imputaciones[0] must be an object"],
    [{ imputaciones: [{}] }, "imputaciones[0].fv must be a positive amount"],
    [{ imputaciones: [{ fv: 0, cuid: 1 }] }, "imputaciones[0].fv must be a positive amount"],
    [{ imputaciones: [{ fv: "-1", cuid: 1 }] }, "imputaciones[0].fv must be a positive amount"],
    [{ imputaciones: [{ fv: 1.005, cuid: 1 }] }, "imputaciones[0].fv must have at most 2 decimals"],
    [{ x: Number.POSITIVE_INFINITY }, "numbers out of range: x"],
  ])("rejects %j", (patch, message) => {
    expect(problems({ ...COBRO, ...patch }).join("; ")).toContain(message);
  });

  test.each(["cobros", "pagos"] as const)(
    "%s rejects missing and empty imputaciones before any request",
    async (kind) => {
      loggedIn();
      const calls = mockApi({});
      const command = cobropago(kind);
      for (const body of [{}, { memo: "new memo" }, { imputaciones: [] }]) {
        const flags = ["--file", file(body)];
        for (const args of [
          ["create", ...flags],
          ["update", "5", ...flags],
        ]) {
          await expectAxiError(command(args), "VALIDATION_ERROR", "imputaciones must be a non-empty array");
        }
      }
      expect(calls).toEqual([]);
    },
  );
});

describe("create", () => {
  test("PUTs the cobro and reports the new id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /cobro": { id: 7 } });
    const body = { ...COBRO, idcomprobante: 201, uniqueid: "sosc-axi-test" };
    expect(await run(["create", "--file", file(body)])).toEqual({
      cobro: "created 7",
      help: ["Run `sosc-axi cobros view 7` to check it"],
    });
    expect(calls[0]).toMatchObject({ method: "PUT", auth: "Bearer jwtc-11", body });
  });

  test("--dry-run validates and sends nothing", async () => {
    const calls = mockApi({});
    expect(await run(["create", "--file", file(COBRO), "--dry-run"])).toEqual({
      request: "PUT /cobro (dry run, nothing sent)",
      body: COBRO,
    });
    await expectAxiError(
      run(["create", "--file", file({ ...COBRO, referencia: "ref" }), "--dry-run"]),
      "VALIDATION_ERROR",
      "referencia is not supported; use memo instead",
    );
    await expectAxiError(run(["create"]), "VALIDATION_ERROR", "--file is required");
    expect(calls).toEqual([]);
  });

  test("a pago can omit the fields that have server defaults", async () => {
    loggedIn();
    const body = { imputaciones: [{ fv: 1 }] };
    const calls = mockApi({ "PUT /pago": { id: "8" } });
    expect(await pagos(["create", "--file", file(body)])).toMatchObject({ pago: "created 8" });
    expect(calls[0]?.body).toEqual(body);
  });

  test("an invalid compra link is rejected by the API", async () => {
    loggedIn();
    mockApi({ "PUT /pago": { id: -14, error: "Error: idcomprobante inválido" } });
    await expectAxiError(
      pagos(["create", "--file", file({ ...COBRO, idcomprobante: 123 })]),
      "API_ERROR",
      "idcomprobante is invalid",
    );
  });
});

describe("update and delete", () => {
  test("update sends only the supplied fields when imputaciones is non-empty", async () => {
    loggedIn();
    const body = { imputaciones: [{ fv: 12 }] };
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(12), "PUT /cobro/5": { id: 5 } });
    expect((await run(["update", "5", "--file", file(body)])).cobro).toBe("updated 5");
    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    expect(calls[1]?.body).toEqual(body);
  });

  test("update validates, and --dry-run sends nothing", async () => {
    const calls = mockApi({});
    await expectAxiError(run(["update", "5", "--file", file({ ...COBRO, fecha: "" })]), "VALIDATION_ERROR", "fecha");
    await expectAxiError(
      run(["update", "5", "--file", file({ ...COBRO, idcomprobante: 123 }), "--dry-run"]),
      "VALIDATION_ERROR",
      "idcomprobante is only supported on create",
    );
    await expectAxiError(
      run(["update", "5", "--file", file({ ...COBRO, referencia: "ref" })]),
      "VALIDATION_ERROR",
      "referencia is not supported",
    );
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
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(14), "DELETE /pago/5": { id: 5 } });
    expect(await pagos(["delete", "5", "--yes"])).toEqual({ pago: "deleted 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });

  test.each([
    ["cobros", 12, "update", "PUT"],
    ["cobros", 12, "delete", "DELETE"],
    ["pagos", 14, "update", "PUT"],
    ["pagos", 14, "delete", "DELETE"],
  ] as const)("%s %s refuses a negative id answer without a retry hint", async (command, op, sub, method) => {
    loggedIn();
    const path = command === "cobros" ? "/cobro/5" : "/pago/5";
    mockApi({ "GET /asiento/detalle/5": asiento(op), [`${method} ${path}`]: { id: -4 } });
    const args = sub === "update" ? ["update", "5", "--file", file(COBRO)] : ["delete", "5", "--yes"];
    const e = await expectAxiError(
      cobropago(command)(args) as Promise<unknown>,
      "API_ERROR",
      `${method} ${path} rejected by the API (id -4): duplicate tipo`,
    );
    expect(e.suggestions).toEqual([]);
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

describe("contract details", () => {
  const fails = (message: string) => async (args: string[]) => expectAxiError(run(args), "VALIDATION_ERROR", message);

  test.each([
    ["view", ["5", "--body", "--x"], "unknown flag --x for `cobros view`"],
    ["create", ["--x"], "unknown flag --x for `cobros create`"],
    ["update", ["5", "--x"], "unknown flag --x for `cobros update`"],
    ["delete", ["5", "--x"], "unknown flag --x for `cobros delete`"],
  ])("%s names itself on bad flags", async (sub, args, message) => {
    await fails(message)([sub, ...args]);
  });

  test("view without --body takes --usuario", async () => {
    loggedIn();
    mockApi({ "GET /cobro/detalle/5": { cabecera: { id: 5 } }, "GET /asiento/detalle/5": asiento(12) });
    expect((await run(["view", "5", "--usuario", "ana@x.com"])).id).toBe("5");
  });

  test("view --body sends the cuit token and maps an empty detalle", async () => {
    loggedIn();
    const calls = mockApi({ "GET /cobro/detalle/3": null });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await run(["view", "3", "--body"]);
    const body = JSON.parse(String(stdout.mock.calls[0]![0]));
    stdout.mockRestore();
    expect(body).toEqual({ imputaciones: [] });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  });

  test("view --body NOT_FOUND hints the listing; non-API errors pass through", async () => {
    loggedIn();
    mockApi({
      "GET /cobro/detalle/1": { error: "Error: Imposible cargar detalles del cobro/pago" },
      "GET /cobro/detalle/2": new Response(JSON.stringify({ error: "Imposible cargar" }), { status: 401 }),
    });
    const e = await expectAxiError(run(["view", "1", "--body"]), "NOT_FOUND");
    expect(e.suggestions).toEqual(["Run `sosc-axi cobros` to list ids"]);
    await expectAxiError(run(["view", "2", "--body"]), "AUTH_REQUIRED");
  });

  test.each([
    [{ idclipro: "12a" }, "idclipro must be a numeric id"],
    [{ idclipro: "a12" }, "idclipro must be a numeric id"],
    [{ idprovinciaiibb: "12a" }, "idprovinciaiibb must be a numeric id"],
    [{ idprovinciaiibb: "a12" }, "idprovinciaiibb must be a numeric id"],
    [{ imputaciones: [{ fv: 1, cuid: "12a" }] }, "imputaciones[0].cuid must be a cuenta id (sosc-axi cuentas)"],
    [{ imputaciones: [{ fv: 1, cuid: "a12" }] }, "imputaciones[0].cuid must be a cuenta id (sosc-axi cuentas)"],
    [{ x: Number.POSITIVE_INFINITY, y: [Number.NaN] }, "numbers out of range: x, y[0]"],
  ])("rejects %j exactly", (patch, message) => {
    expect(problems({ ...COBRO, ...patch })).toEqual([message]);
  });

  test("joins every problem in the error", async () => {
    await expectAxiError(
      run(["create", "--file", file({ ...COBRO, fecha: "", idcuenta: "x" })]),
      "VALIDATION_ERROR",
      /^invalid cobro: fecha must be AAAA-MM-DD; idcuenta must be a numeric id$/,
    );
  });

  test("create and update without --file show an example", async () => {
    const e1 = await fails("--file is required")(["create"]);
    expect(e1.suggestions).toEqual(["sosc-axi cobros create --file cobro.json --dry-run"]);
    const e2 = await fails("--file is required")(["update", "5"]);
    expect(e2.suggestions).toEqual(["sosc-axi cobros update 5 --file cobro.json --dry-run"]);
  });

  test("create without an id in the response hints how to check", async () => {
    loggedIn();
    mockApi({ "PUT /cobro": {} });
    const e = await expectAxiError(run(["create", "--file", file(COBRO)]), "API_ERROR", "may or may not");
    expect(e.suggestions).toEqual(["Run `sosc-axi cobros` with the --periodo of its fecha to check"]);
  });

  test("update reports and hints; refusals hint the way out", async () => {
    loggedIn();
    mockApi({
      "GET /asiento/detalle/5": asiento(12),
      "PUT /cobro/5": { id: 5 },
      "GET /asiento/detalle/6": asiento(14),
      "GET /asiento/detalle/7": asiento(12, "2026-12-11"),
    });
    expect(await run(["update", "5", "--file", file(COBRO)])).toEqual({
      cobro: "updated 5",
      help: ["Run `sosc-axi cobros view 5` to check it"],
    });
    const other = await fails("not a cobro")(["update", "6", "--file", file(COBRO)]);
    expect(other.suggestions).toEqual(["Run `sosc-axi cobros` to list ids"]);
    const deleted = await fails("cobro 7 is deleted")(["update", "7", "--file", file(COBRO)]);
    expect(deleted.suggestions).toEqual(["Create a new one: `sosc-axi cobros create --file cobro.json`"]);
  });

  test("delete without --yes hints both steps", async () => {
    const e = await fails("needs --yes")(["delete", "5"]);
    expect(e.suggestions).toEqual([
      "Run `sosc-axi cobros view 5` to check it is the right one",
      "sosc-axi cobros delete 5 --yes",
    ]);
  });
});
