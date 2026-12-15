import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asientos } from "../../src/commands/asientos.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

const ROW = {
  id: 951099901,
  fecha: "2026-09-30T03:00:00.000Z",
  comprobante: "U-0000-00000582",
  montototal: 153325.62,
  idcentrocosto: 51106,
  eliminado: false,
  memo: "Asiento de cierre de IIBB - CABA",
};

test("lists the asientos of the month, leaving deleted ones out", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /asiento/listado/mes?pagina=1&registros=50": { items: [ROW, { ...ROW, id: 2, eliminado: true }] },
  });
  expect(await asientos.run([], undefined)).toEqual({
    cuit: "20123456789",
    count: "1 asientos in mes, page 1",
    asientos: [
      {
        id: "951099901",
        fecha: "2026-09-30",
        comprobante: "U-0000-00000582",
        total: 153325.62,
        memo: "Asiento de cierre de IIBB - CABA",
      },
    ],
  });
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
});

test("lists an inclusive single-day range, sending the next day across a year boundary", async () => {
  loggedIn();
  mockApi({
    "GET /asiento/listado/entre_fechas?pagina=3&registros=2&fecha_desde=2026-12-31&fecha_hasta=2027-01-01": {
      items: [
        { ...ROW, fecha: "2026-12-31T03:00:00.000Z" },
        { ...ROW, eliminado: true },
      ],
    },
  });
  const out = await asientos.run(
    ["--desde", "2026-12-31", "--hasta", "2026-12-31", "--pagina", "2", "--registros", "2"],
    undefined,
  );
  expect(out).toMatchObject({
    count: "1 asientos in 2026-12-31 to 2026-12-31, page 2",
    asientos: [{ id: "951099901", fecha: "2026-12-31" }],
    help: ["Run with `--pagina 3` for more"],
  });
});

test.each([
  [["--desde", "2026-09-01"], "--desde and --hasta go together"],
  [["--hasta", "2026-09-30"], "--desde and --hasta go together"],
  [
    ["--desde", "2026-09-01", "--hasta", "2026-09-30", "--periodo", "mes"],
    "use --periodo or --desde/--hasta, not both",
  ],
  [["--desde", "2026-09-01", "--hasta", "2026-09-31"], "--hasta must be AAAA-MM-DD"],
])("rejects range arguments %p before calling the API", async (args, message) => {
  loggedIn();
  const calls = mockApi({});
  await expectAxiError(asientos.run(args, undefined), "VALIDATION_ERROR", message);
  expect(calls).toEqual([]);
});

test("pages by row offset and hints the next page when full, even if every row was deleted", async () => {
  loggedIn();
  mockApi({ "GET /asiento/listado/anio?pagina=3&registros=2": { items: [{ eliminado: true }, { eliminado: true }] } });
  expect(await asientos.run(["--periodo", "anio", "--pagina", "2", "--registros", "2"], undefined)).toEqual({
    asientos: "0 asientos on page 2 (anio)",
    help: ["Run with `--pagina 3` for more"],
  });
});

test("empty listing", async () => {
  loggedIn();
  mockApi({ "GET /asiento/listado/hoy?pagina=1&registros=50": { items: [] } });
  expect(await asientos.run(["--periodo", "hoy"], undefined)).toEqual({ asientos: "0 asientos in hoy" });
});

test("rejects an unknown --periodo before calling the API", async () => {
  loggedIn();
  const calls = mockApi({});
  await expectAxiError(asientos.run(["--periodo", "entre_fechas"], undefined), "VALIDATION_ERROR", "--periodo");
  expect(calls).toEqual([]);
});

test("view <id> shows the asiento with its imputaciones", async () => {
  loggedIn();
  mockApi({
    "GET /asiento/detalle/951099901": {
      cabecera: {
        id: 951099901,
        fecha: ROW.fecha,
        letra: "U",
        puntoventa: 0,
        numero: 582,
        centrocosto: "General",
        memo: ROW.memo,
      },
      imputaciones: [
        { identificador: "mov_fondo", montodebe: 153325.62, montohaber: 0, cuenta: "Ingresos Brutos" },
        { identificador: "mov_fondo", montodebe: 0, montohaber: 153325.62, cuenta: "Impuesto IIBB A Pagar CABA" },
      ],
    },
  });
  expect(await asientos.run(["view", "951099901"], undefined)).toEqual({
    id: "951099901",
    fecha: "2026-09-30",
    comprobante: "U-0000-00000582",
    centrocosto: "General",
    memo: "Asiento de cierre de IIBB - CABA",
    imputaciones: [
      { cuenta: "Ingresos Brutos", debe: 153325.62, haber: 0 },
      { cuenta: "Impuesto IIBB A Pagar CABA", debe: 0, haber: 153325.62 },
    ],
  });
});

test("view of an empty detail falls back to the requested id", async () => {
  loggedIn();
  mockApi({ "GET /asiento/detalle/5": {} });
  expect(await asientos.run(["view", "5"], undefined)).toMatchObject({ id: "5", imputaciones: [] });
});

test("view of an unknown id is NOT_FOUND", async () => {
  loggedIn();
  mockApi({ "GET /asiento/detalle/1": { error: "Error: Imposible cargar detalles del asiento" } });
  await expectAxiError(asientos.run(["view", "1"], undefined), "NOT_FOUND", "asiento 1 not found");
});

test("view passes other API errors through", async () => {
  loggedIn();
  mockApi({ "GET /asiento/detalle/1": { error: "Error: boom" } });
  await expectAxiError(asientos.run(["view", "1"], undefined), "API_ERROR", "boom");
});

test("view needs a numeric id", async () => {
  loggedIn();
  await expectAxiError(asientos.run(["view", "x"], undefined), "VALIDATION_ERROR", "numeric asientos id");
});

const DETALLE = {
  cabecera: {
    id: 960419085,
    fecha: "2026-10-20T03:00:00.000Z",
    idtipo_operacion: 103,
    letra: "U",
    puntoventa: 0,
    numero: 587,
    idprovinciaiibb: null,
    idcentrocosto: 0,
    memo: null,
  },
  imputaciones: [
    { identificador: "mov_fondo", montodebe: 100.5, montohaber: 0, idcuenta: 14389570, memo: "fila 1" },
    { identificador: "mov_fondo", montodebe: 0, montohaber: 100.5, idcuenta: 14389572, memo: null },
  ],
};

test("view --body refuses sub-cent amounts", async () => {
  loggedIn();
  const imputaciones = [
    { montodebe: 2718002.825, montohaber: 0, idcuenta: 14389570, cuenta: "Banco" },
    { montodebe: 0, montohaber: 2718002.825, idcuenta: 14389572, cuenta: "Caja" },
  ];
  mockApi({ "GET /asiento/detalle/9": { ...DETALLE, imputaciones } });
  await expectAxiError(run(["view", "9", "--body"]), "VALIDATION_ERROR", "imputaciones[1] (Caja) 2718002.825");
});

const ASIENTO = {
  fecha: "2026-12-11",
  memo: "Depósito",
  idcentrocosto: "51106",
  imputaciones: [
    { cuid: "14389570", fd: "60.00", fh: "0" },
    { cuid: 14389572, fh: 40 },
    { cuid: "14389572", fd: 0, fh: 20 },
  ],
};

const file = (body: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "asiento-")), "asiento.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};
const run = (args: string[]) => asientos.run(args, undefined) as Promise<Record<string, unknown>>;

test("view --body exports integer IDs that update sends unchanged", async () => {
  loggedIn();
  const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "PUT /asiento/5": { id: 5 } });
  const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
  expect(await asientos.run(["view", "5", "--body"], undefined)).toBe("");
  const body = JSON.parse(String(stdout.mock.calls[0]![0]));
  stdout.mockRestore();
  expect(body).toEqual({
    fecha: "2026-10-20",
    memo: "",
    idcentrocosto: 0,
    imputaciones: [
      { cuid: 14389570, fd: 100.5, fh: 0, memo: "fila 1" },
      { cuid: 14389572, fd: 0, fh: 100.5 },
    ],
  });
  await run(["update", "5", "--file", file(body)]);
  expect(calls.at(-1)?.body).toEqual(body);
});

describe("create", () => {
  test("PUTs the asiento and reports the new id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /asiento": { id: 77 } });
    expect(await run(["create", "--file", file(ASIENTO)])).toEqual({
      asiento: "created 77",
      help: ["Run `sosc-axi asientos view 77` to check it"],
    });
    expect(calls[0]).toMatchObject({ method: "PUT", auth: "Bearer jwtc-11", body: ASIENTO });
  });

  test("the body from view --body passes validation", async () => {
    const calls = mockApi({});
    const body = {
      fecha: "2026-10-20",
      memo: "",
      idcentrocosto: 0,
      imputaciones: [
        { cuid: 1, fd: 100.5, fh: 0 },
        { cuid: 2, fd: 0, fh: 100.5 },
      ],
    };
    expect((await run(["create", "--file", file(body), "--dry-run"])).request).toBe(
      "PUT /asiento (dry run, nothing sent)",
    );
    expect(calls).toEqual([]);
  });

  test.each([
    [{ ...ASIENTO, fecha: "11/12/2026" }, "fecha must be AAAA-MM-DD"],
    [{ ...ASIENTO, memo: 5 }, "memo must be a string"],
    [{ ...ASIENTO, idcentrocosto: "x" }, "idcentrocosto must be a numeric id"],
    [{ ...ASIENTO, imputaciones: [ASIENTO.imputaciones[0]] }, "at least 2"],
    [{ ...ASIENTO, imputaciones: "x" }, "at least 2"],
    [{ ...ASIENTO, imputaciones: [1, ...ASIENTO.imputaciones] }, "imputaciones[0] must be an object"],
    [{ ...ASIENTO, imputaciones: [{ ...ASIENTO.imputaciones[0], cuid: "Caja" }, ASIENTO.imputaciones[1]] }, "cuid"],
    [
      {
        ...ASIENTO,
        imputaciones: [
          { cuid: 1, fd: 5, fh: 5 },
          { cuid: 2, fh: 0 },
        ],
      },
      "imputaciones[0] needs either",
    ],
    [
      {
        ...ASIENTO,
        imputaciones: [
          { cuid: 1, fd: -5 },
          { cuid: 2, fh: "1e3" },
        ],
      },
      "imputaciones[1] needs either",
    ],
    [
      {
        ...ASIENTO,
        imputaciones: [
          { cuid: 1, fd: 5 },
          { cuid: 2, fh: 4.99 },
        ],
      },
      "debe 5 and haber 4.99 must match",
    ],
    [
      {
        ...ASIENTO,
        imputaciones: [
          { cuid: 1, fd: 1.004 },
          { cuid: 2, fd: "1.004" },
          { cuid: 3, fh: 2.008 },
        ],
      },
      "imputaciones[0] amount must have at most 2 decimals; imputaciones[1] amount must have at most 2 decimals; imputaciones[2] amount",
    ],
  ])("rejects %j", async (body, message) => {
    const calls = mockApi({});
    await expectAxiError(run(["create", "--file", file(body)]), "VALIDATION_ERROR", message);
    expect(calls).toEqual([]);
  });

  test("rejects numbers JSON cannot represent", async () => {
    const path = file({});
    writeFileSync(path, JSON.stringify(ASIENTO).replace('"60.00"', "1e400"));
    await expectAxiError(run(["create", "--file", path]), "VALIDATION_ERROR", "invalid asiento");
  });

  test("a response without an id may or may not have created it", async () => {
    loggedIn();
    mockApi({ "PUT /asiento": { ok: true } });
    const e = await expectAxiError(run(["create", "--file", file(ASIENTO)]), "API_ERROR", "may or may not");
    expect(e.suggestions.join()).toContain("--periodo");
  });
});

describe("update and delete", () => {
  const NOT_MANUAL = { cabecera: { ...DETALLE.cabecera, idtipo_operacion: 2 } };

  test("updates the asiento with the id only in the path", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "PUT /asiento/5": { id: 5 } });
    expect((await run(["update", "5", "--file", file(ASIENTO)])).asiento).toBe("updated 5");
    expect(calls[1]?.body).toEqual(ASIENTO);
  });

  test("update validates, and --dry-run sends nothing", async () => {
    const calls = mockApi({});
    await expectAxiError(run(["update", "5", "--file", file({ ...ASIENTO, fecha: "" })]), "VALIDATION_ERROR", "fecha");
    const out = await run(["update", "5", "--file", file(ASIENTO), "--dry-run"]);
    expect(out).toEqual({ request: "PUT /asiento/5 (dry run, nothing sent)", body: ASIENTO });
    expect(calls).toEqual([]);
  });

  test("delete needs --yes", async () => {
    const calls = mockApi({});
    const e = await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    expect(e.suggestions).toContain("sosc-axi asientos delete 5 --yes");
    expect(calls).toEqual([]);
  });

  test("delete --yes DELETEs a manual asiento", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "DELETE /asiento/5": { id: 5 } });
    expect(await run(["delete", "5", "--yes"])).toEqual({ asiento: "deleted 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });

  test.each([
    ["update", "PUT"],
    ["delete", "DELETE"],
  ])("%s refuses a negative id answer without a retry hint", async (sub, method) => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/5": DETALLE, [`${method} /asiento/5`]: { id: -4 } });
    const args = sub === "update" ? ["update", "5", "--file", file(ASIENTO)] : ["delete", "5", "--yes"];
    const e = await expectAxiError(
      run(args),
      "API_ERROR",
      `${method} /asiento/5 rejected by the API (id -4): duplicate tipo`,
    );
    expect(e.suggestions).toEqual([]);
  });

  test.each([
    ["update", "--file"],
    ["delete", "--yes"],
  ])("%s refuses the asiento of a venta, compra, cobro or pago", async (sub, flag) => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": NOT_MANUAL, "GET /asiento/detalle/6": {} });
    const args = flag === "--file" ? [flag, file(ASIENTO)] : [flag];
    const e = await expectAxiError(
      run([sub, "5", ...args]),
      "VALIDATION_ERROR",
      "not a manual asiento (idtipo_operacion 2)",
    );
    expect(e.suggestions.join()).toContain("ventas");
    await expectAxiError(run([sub, "6", ...args]), "VALIDATION_ERROR", "idtipo_operacion unknown");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  test("a deleted asiento: view says so, delete is a no-op, update refuses", async () => {
    loggedIn();
    const deleted = { ...DETALLE, cabecera: { ...DETALLE.cabecera, fechabaja: "2026-12-11T04:09:48.243Z" } };
    const calls = mockApi({ "GET /asiento/detalle/5": deleted });
    expect((await run(["view", "5"])).deleted).toBe("2026-12-11");
    expect(await run(["delete", "5", "--yes"])).toEqual({ asiento: "5 already deleted (no-op)" });
    await expectAxiError(run(["update", "5", "--file", file(ASIENTO)]), "VALIDATION_ERROR", "asiento 5 is deleted");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "GET"]);
  });

  test("an unknown id is NOT_FOUND", async () => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/1": { error: "Error: Imposible cargar detalles del asiento" } });
    await expectAxiError(run(["delete", "1", "--yes"]), "NOT_FOUND", "asiento 1 not found");
  });

  test.each(["update", "delete"])("%s needs a numeric id", async (sub) => {
    const e = await expectAxiError(run([sub, "x"]), "VALIDATION_ERROR", "numeric asientos id");
    expect(e.suggestions).toContain(`sosc-axi asientos ${sub} <id>`);
  });
});

describe("contract details", () => {
  test.each([
    [[], "unknown flag --x for `asientos`"],
    [["view", "5"], "unknown flag --x for `asientos view`"],
    [["create"], "unknown flag --x for `asientos create`"],
    [["update", "5"], "unknown flag --x for `asientos update`"],
    [["delete", "5"], "unknown flag --x for `asientos delete`"],
  ])("%p names itself on bad flags", async (args, message) => {
    await expectAxiError(run([...args, "--x"]), "VALIDATION_ERROR", message);
  });

  test.each([
    [["--periodo", "x"], /^--periodo must be one of hoy, ayer, semana, mes, mes_anterior, anio$/],
    [["--pagina", "0"], /^--pagina must be a positive integer$/],
    [["--registros", "x"], /^--registros must be a positive integer$/],
  ])("list rejects %p", async (args, message) => {
    await expectAxiError(run(args), "VALIDATION_ERROR", message);
  });

  test("a null listing is empty", async () => {
    loggedIn();
    mockApi({ "GET /asiento/listado/mes?pagina=1&registros=50": null });
    expect(await run([])).toEqual({ asientos: "0 asientos in mes" });
  });

  test("view needs a numeric id, hinting the usage", async () => {
    const e = await expectAxiError(run(["view", "x"]), "VALIDATION_ERROR");
    expect(e.suggestions).toContain("sosc-axi asientos view <id>");
  });

  test("view --body keeps only the ids it has", async () => {
    loggedIn();
    mockApi({
      "GET /asiento/detalle/5": { cabecera: { fecha: "2026-10-20", idprovinciaiibb: 19 } },
      "GET /asiento/detalle/6": null,
    });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    await run(["view", "5", "--body"]);
    await run(["view", "6", "--body"]);
    const bodies = stdout.mock.calls.map((c) => JSON.parse(String(c[0])));
    stdout.mockRestore();
    expect(bodies).toEqual([
      { fecha: "2026-10-20", memo: "", idprovinciaiibb: 19, imputaciones: [] },
      { fecha: "", memo: "", imputaciones: [] },
    ]);
  });

  const BAL = [
    { cuid: 1, fd: 5 },
    { cuid: 2, fh: 5 },
  ];
  test.each([
    [{ fecha: undefined }, "fecha must be AAAA-MM-DD"],
    [{ idprovinciaiibb: "x" }, "idprovinciaiibb must be a numeric id"],
    [{ idcentrocosto: "12a" }, "idcentrocosto must be a numeric id"],
    [{ idcentrocosto: "a12" }, "idcentrocosto must be a numeric id"],
    [{ imputaciones: "x" }, "imputaciones must be an array of at least 2"],
    [
      { imputaciones: [{ ...BAL[0], cuid: "12a" }, BAL[1]] },
      "imputaciones[0].cuid must be a cuenta id (sosc-axi cuentas)",
    ],
    [
      { imputaciones: [{ ...BAL[0], cuid: "a12" }, BAL[1]] },
      "imputaciones[0].cuid must be a cuenta id (sosc-axi cuentas)",
    ],
    [
      {
        imputaciones: [
          { cuid: 1, fd: -5, fh: 5 },
          { cuid: 2, fd: 5, fh: -5 },
        ],
      },
      "imputaciones[0] needs either fd or fh, a positive amount; imputaciones[1] needs either fd or fh, a positive amount",
    ],
    [{ x: Number.POSITIVE_INFINITY, y: [Number.POSITIVE_INFINITY] }, "numbers out of range: x, y[0]"],
  ])("rejects %j exactly", async (patch, message) => {
    // JSON.stringify writes Infinity as null; put it back so the file holds it.
    const path = file({});
    writeFileSync(path, JSON.stringify({ ...ASIENTO, ...patch }).replace(/null/g, "1e400"));
    const e = await expectAxiError(run(["create", "--file", path]), "VALIDATION_ERROR");
    expect(e.message).toBe(`invalid asiento: ${message}`);
  });

  test("accepts a null memo", async () => {
    expect((await run(["create", "--file", file({ ...ASIENTO, memo: null }), "--dry-run"])).request).toBeDefined();
  });

  test("the file must hold one asiento", async () => {
    await expectAxiError(run(["create", "--file", file([])]), "VALIDATION_ERROR", /\(one asiento\)$/);
  });

  test("create and update without --file show an example", async () => {
    const e1 = await expectAxiError(run(["create"]), "VALIDATION_ERROR", "--file is required");
    expect(e1.suggestions).toEqual(["sosc-axi asientos create --file asiento.json --dry-run"]);
    const e2 = await expectAxiError(run(["update", "5"]), "VALIDATION_ERROR", "--file is required");
    expect(e2.suggestions).toEqual(["sosc-axi asientos update 5 --file asiento.json --dry-run"]);
  });

  test.each([{ idasiento: 8 }, { idcomprobante: 8 }])("create reads the new id from %j", async (res) => {
    loggedIn();
    mockApi({ "PUT /asiento": res });
    expect((await run(["create", "--file", file(ASIENTO)])).asiento).toBe("created 8");
  });

  test("create without an id names the asiento in the retry hint", async () => {
    loggedIn();
    mockApi({ "PUT /asiento": {} });
    const e = await expectAxiError(
      run(["create", "--file", file({ ...ASIENTO, uniqueid: "u1" })]),
      "API_ERROR",
      "without a asiento id",
    );
    expect(e.suggestions).toContain('Retry with "uniqueid": "u1" in the JSON so the asiento is not created twice');
  });

  test("update reports and hints; a deleted one hints a new one", async () => {
    loggedIn();
    mockApi({
      "GET /asiento/detalle/5": DETALLE,
      "PUT /asiento/5": { id: 5 },
      "GET /asiento/detalle/7": { cabecera: { idtipo_operacion: 103, fechabaja: "2026-12-11" } },
    });
    expect(await run(["update", "5", "--file", file(ASIENTO)])).toEqual({
      asiento: "updated 5",
      help: ["Run `sosc-axi asientos view 5` to check it"],
    });
    const e = await expectAxiError(run(["update", "7", "--file", file(ASIENTO)]), "VALIDATION_ERROR", "is deleted");
    expect(e.suggestions).toEqual(["Create a new one: `sosc-axi asientos create --file asiento.json`"]);
  });

  test("delete without --yes hints both steps", async () => {
    const e = await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    expect(e.suggestions).toEqual([
      "Run `sosc-axi asientos view 5` to check it is the right one",
      "sosc-axi asientos delete 5 --yes",
    ]);
  });
});
