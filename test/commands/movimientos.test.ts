import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { movimientos } from "../../src/commands/movimientos.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

const ROW = {
  id: 527400823,
  fecha: "2025-01-06T03:00:00.000Z",
  comprobante: "T-0000-00000837",
  montototal: 1495634.12,
  idcentrocosto: 51106,
  eliminado: false,
  archivado: false,
  memo: "Pago Tarjeta",
};

const DETALLE = {
  cabecera: {
    id: 527400823,
    fecha: ROW.fecha,
    idtipo_operacion: 3,
    letra: "T",
    puntoventa: 0,
    numero: 837,
    idprovinciaiibb: 19,
    idcentrocosto: 51106,
    centrocosto: "General",
    memo: "",
  },
  imputaciones: [
    { identificador: "mov_fondo", montodebe: 100.5, montohaber: 0, idcuenta: 14389633, cuenta: "Tarjeta", memo: null },
    { identificador: "mov_fondo", montodebe: 0, montohaber: 100.5, idcuenta: 14389570, cuenta: "Banco", memo: "x" },
  ],
};
const ASIENTO = { cabecera: { ...DETALLE.cabecera, idtipo_operacion: 103, letra: "U" } };
const DELETED = { ...DETALLE, cabecera: { ...DETALLE.cabecera, fechabaja: "2025-07-08T16:46:16.803Z" } };
const UNKNOWN = { error: "Error: Imposible cargar detalles del movimiento" };

const BODY = {
  fecha: "2026-10-08",
  memo: "Depósito",
  imputaciones: [
    { cuid: 310, fd: 25000, fh: 0, pf: "x" },
    { cuid: 301, fd: 0, fh: 25000 },
  ],
};

const file = (body: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "movimiento-")), "movimiento.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};
const run = (args: string[]) => movimientos.run(args, undefined) as Promise<Record<string, unknown>>;

describe("list", () => {
  test("lists the month, leaving deleted ones out and flagging archived ones", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /movimiento/listado/mes?pagina=1&registros=50": {
        items: [ROW, { ...ROW, id: 2, eliminado: true }, { ...ROW, id: 3, archivado: true }],
      },
    });
    expect(await run([])).toEqual({
      cuit: "20123456789",
      count: "2 movimientos in mes, page 1",
      movimientos: [
        {
          id: "527400823",
          fecha: "2025-01-06",
          comprobante: "T-0000-00000837",
          total: 1495634.12,
          memo: "Pago Tarjeta",
        },
        {
          id: "3",
          fecha: "2025-01-06",
          comprobante: "T-0000-00000837",
          total: 1495634.12,
          memo: "Pago Tarjeta",
          archivado: true,
        },
      ],
    });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  });

  test("pages by row offset and hints the next page when full", async () => {
    loggedIn();
    mockApi({
      "GET /movimiento/listado/anio?pagina=3&registros=2": { items: [{ eliminado: true }, { eliminado: true }] },
    });
    expect(await run(["--periodo", "anio", "--pagina", "2", "--registros", "2"])).toEqual({
      movimientos: "0 movimientos on page 2 (anio)",
      help: ["Run with `--pagina 3` for more"],
    });
  });

  test("empty and null listings", async () => {
    loggedIn();
    mockApi({ "GET /movimiento/listado/hoy?pagina=1&registros=50": null });
    expect(await run(["--periodo", "hoy"])).toEqual({ movimientos: "0 movimientos in hoy" });
  });

  test("rejects an unknown --periodo before calling the API", async () => {
    const calls = mockApi({});
    await expectAxiError(run(["--periodo", "entre_fechas"]), "VALIDATION_ERROR", "--periodo");
    expect(calls).toEqual([]);
  });
});

describe("view", () => {
  test("shows the movimiento with its imputaciones", async () => {
    loggedIn();
    mockApi({ "GET /movimiento/detalle/527400823": { ...DETALLE, cabecera: { ...DETALLE.cabecera, memo: "m" } } });
    expect(await run(["view", "527400823"])).toEqual({
      id: "527400823",
      fecha: "2025-01-06",
      comprobante: "T-0000-00000837",
      centrocosto: "General",
      memo: "m",
      imputaciones: [
        { cuenta: "Tarjeta", debe: 100.5, haber: 0 },
        { cuenta: "Banco", debe: 0, haber: 100.5 },
      ],
    });
  });

  test("--body prints the PUT body", async () => {
    loggedIn();
    mockApi({ "GET /movimiento/detalle/5": DETALLE });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await movimientos.run(["view", "5", "--body"], undefined)).toBe("");
    expect(JSON.parse(String(stdout.mock.calls[0]![0]))).toEqual({
      fecha: "2025-01-06",
      memo: "",
      idcentrocosto: "51106",
      idprovinciaiibb: "19",
      imputaciones: [
        { cuid: "14389633", fd: 100.5, fh: 0 },
        { cuid: "14389570", fd: 0, fh: 100.5, memo: "x" },
      ],
    });
    stdout.mockRestore();
  });

  test("--body refuses sub-cent amounts", async () => {
    loggedIn();
    const [a, b] = DETALLE.imputaciones;
    mockApi({
      "GET /movimiento/detalle/5": {
        ...DETALLE,
        imputaciones: [
          { ...a, montodebe: 0.0001 },
          { ...b, montohaber: 0.0001 },
        ],
      },
    });
    await expectAxiError(run(["view", "5", "--body"]), "VALIDATION_ERROR", "imputaciones[0] (Tarjeta) 0.0001");
  });

  test("an unknown id, an asiento or an empty detalle is NOT_FOUND", async () => {
    loggedIn();
    mockApi({
      "GET /movimiento/detalle/1": UNKNOWN,
      "GET /movimiento/detalle/2": ASIENTO,
      "GET /movimiento/detalle/3": null,
    });
    for (const id of ["1", "2", "3"]) {
      const e = await expectAxiError(run(["view", id]), "NOT_FOUND", `movimiento ${id} not found`);
      expect(e.suggestions).toEqual(["Run `sosc-axi movimientos` to list ids"]);
    }
  });

  test("passes other API errors through", async () => {
    loggedIn();
    mockApi({ "GET /movimiento/detalle/1": { error: "Error: boom" } });
    await expectAxiError(run(["view", "1"]), "API_ERROR", "boom");
  });

  test.each(["view", "update", "delete", "archive"])("%s needs a numeric id", async (sub) => {
    const e = await expectAxiError(run([sub, "x"]), "VALIDATION_ERROR", "numeric movimientos id");
    expect(e.suggestions).toContain(`sosc-axi movimientos ${sub} <id>`);
  });
});

describe("create", () => {
  test("PUTs the movimiento, undocumented imputacion fields untouched, and reports the new id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /movimiento": { id: 77 } });
    expect(await run(["create", "--file", file(BODY)])).toEqual({
      movimiento: "created 77",
      help: ["Run `sosc-axi movimientos view 77` to check it"],
    });
    expect(calls[0]).toMatchObject({ method: "PUT", body: BODY });
  });

  test("--dry-run sends nothing", async () => {
    const calls = mockApi({});
    expect(await run(["create", "--file", file(BODY), "--dry-run"])).toEqual({
      request: "PUT /movimiento (dry run, nothing sent)",
      body: BODY,
    });
    expect(calls).toEqual([]);
  });

  test("validates like an asiento", async () => {
    const calls = mockApi({});
    const bad = { ...BODY, imputaciones: [BODY.imputaciones[0], { cuid: 301, fh: 1 }] };
    await expectAxiError(run(["create", "--file", file(bad)]), "VALIDATION_ERROR", "invalid movimiento: debe 25000");
    await expectAxiError(run(["create"]), "VALIDATION_ERROR", "--file is required");
    expect(calls).toEqual([]);
  });

  const CHECK =
    "Before retrying, check it was not created in CUIT 20123456789 dated 2026-10-08: `sosc-axi movimientos --periodo <periodo covering that date>` with that CUIT active, or that CUIT's web Movimiento de fondos screen if no --periodo covers it. An empty listing alone does not prove it was not created: the server can finish a lost write late";

  test.each([[{ ok: true }], [{ idcomprobante: 77 }]])(
    "a response %j without an id may or may not have created it; no uniqueid retry hint",
    async (res) => {
      loggedIn();
      mockApi({ "PUT /movimiento": res });
      const e = await expectAxiError(
        run(["create", "--file", file({ ...BODY, uniqueid: "u-1" })]),
        "API_ERROR",
        "may or may not",
      );
      expect(e.suggestions).toEqual([CHECK]);
    },
  );

  test("an API error suggests checking the books, not a uniqueid retry", async () => {
    loggedIn();
    mockApi({ "PUT /movimiento": { error: "Error: tiempo agotado" } });
    const e = await expectAxiError(run(["create", "--file", file({ ...BODY, uniqueid: "u-1" })]), "API_ERROR");
    expect(e.suggestions).toEqual([CHECK]);
  });

  test("a network error suggests only the check, on the same account, never a plain retry", async () => {
    seed({
      default: "ana@x.com",
      accounts: {
        "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] },
        "bob@x.com": { jwt: "u", cuit: "22", cuits: [{ id: "22", cuit: "20987654321", jwtc: "jwtc-22" }] },
      },
    });
    process.env.SOSC_API_URL = "http://127.0.0.1:1";
    const e = await expectAxiError(run(["create", "--file", file(BODY), "--usuario", "bob@x.com"]), "NETWORK_ERROR");
    expect(e.suggestions).toEqual([
      "Before retrying, check it was not created in CUIT 20987654321 dated 2026-10-08: `sosc-axi movimientos --periodo <periodo covering that date> --usuario bob@x.com` with that CUIT active, or that CUIT's web Movimiento de fondos screen if no --periodo covers it. An empty listing alone does not prove it was not created: the server can finish a lost write late",
    ]);
  });

  test("a refused CUIT token keeps the login hint: nothing was created", async () => {
    loggedIn();
    mockApi({ "PUT /movimiento": new Response(JSON.stringify({ error: "Error: token invalido" }), { status: 401 }) });
    const e = await expectAxiError(run(["create", "--file", file(BODY)]), "AUTH_REQUIRED");
    expect(e.suggestions).toHaveLength(1);
    expect(e.suggestions[0]).toContain("sosc-axi login");
    expect(e.suggestions.join()).not.toContain("Before retrying");
  });
});

describe("update, delete and archive", () => {
  test("update PUTs the whole movimiento", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "PUT /movimiento/5": { id: 5 } });
    expect(await run(["update", "5", "--file", file(BODY)])).toEqual({
      movimiento: "updated 5",
      help: ["Run `sosc-axi movimientos view 5` to check it"],
    });
    expect(calls[1]).toMatchObject({ method: "PUT", body: BODY });
  });

  test("update validates, and --dry-run sends nothing", async () => {
    const calls = mockApi({});
    await expectAxiError(run(["update", "5", "--file", file({ ...BODY, fecha: "" })]), "VALIDATION_ERROR", "fecha");
    expect(await run(["update", "5", "--file", file(BODY), "--dry-run"])).toEqual({
      request: "PUT /movimiento/5 (dry run, nothing sent)",
      body: BODY,
    });
    expect(calls).toEqual([]);
  });

  test("delete needs --yes", async () => {
    const calls = mockApi({});
    const e = await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    expect(e.suggestions).toContain("sosc-axi movimientos delete 5 --yes");
    expect(calls).toEqual([]);
  });

  test("delete --yes DELETEs it", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "DELETE /movimiento/5": { id: 5 } });
    expect(await run(["delete", "5", "--yes"])).toEqual({ movimiento: "deleted 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });

  test.each([
    ["update", "PUT"],
    ["delete", "DELETE"],
  ])("%s refuses a negative id answer without a retry hint", async (sub, method) => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/5": DETALLE, [`${method} /movimiento/5`]: { id: -4 } });
    const args = sub === "update" ? ["update", "5", "--file", file(BODY)] : ["delete", "5", "--yes"];
    const e = await expectAxiError(
      run(args),
      "API_ERROR",
      `${method} /movimiento/5 rejected by the API (id -4): duplicate tipo`,
    );
    expect(e.suggestions).toEqual([]);
  });

  test("a deleted one: delete is a no-op, update refuses", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DELETED });
    expect(await run(["delete", "5", "--yes"])).toEqual({ movimiento: "5 already deleted (no-op)" });
    await expectAxiError(run(["update", "5", "--file", file(BODY)]), "VALIDATION_ERROR", "movimiento 5 is deleted");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  test("archive PUTs archivar", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": DETALLE, "PUT /movimiento/archivar/5": { archivado: true } });
    expect(await run(["archive", "5"])).toEqual({ movimiento: "archived 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
  });

  test("archive answered with archivado false is NOT_FOUND", async () => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/5": DETALLE, "PUT /movimiento/archivar/5": { archivado: false } });
    await expectAxiError(run(["archive", "5"]), "NOT_FOUND", "movimiento 5 not found");
  });

  test.each([
    ["update", "--file"],
    ["delete", "--yes"],
    ["archive", null],
  ])("%s of an unknown id or a non-movimiento is NOT_FOUND, without writing", async (sub, flag) => {
    loggedIn();
    const calls = mockApi({
      "GET /asiento/detalle/1": { error: "Error: Imposible cargar detalles del asiento" },
      "GET /asiento/detalle/2": ASIENTO,
    });
    const args = flag === "--file" ? [flag, file(BODY)] : flag ? [flag] : [];
    await expectAxiError(run([sub, "1", ...args]), "NOT_FOUND", "movimiento 1 not found");
    await expectAxiError(run([sub, "2", ...args]), "NOT_FOUND", "movimiento 2 not found");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });
});
