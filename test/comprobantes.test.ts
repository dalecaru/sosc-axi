import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  amount,
  asientoBody,
  asientoDetalle,
  asientoProblems,
  createComprobante,
  detalle,
  listado,
  nextDay,
  nonFinite,
  periodoFiscal,
  readBody,
  validCuit,
  writeComprobante,
} from "../src/comprobantes.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "./helpers.ts";

useSandbox();

const ITEM = {
  id: 7,
  fecha: "2026-09-17T03:00:00.000Z",
  factura: "FA-0001-00000001",
  montototal: 1500.5,
  cae: "861",
  clipro: { cuit: "30712345671", clipro: " Estudio SRL " },
};
const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });
const run = (args: string[], command: "compras" | "pagos" = "compras") =>
  listado({ command, party: "proveedor", args, path: (p) => `/x/${p}` }) as Promise<Record<string, unknown>>;

describe("listado", () => {
  test("defaults to mes, page 1 of 50, with the per-CUIT token, mapping rows", async () => {
    loggedIn();
    const calls = mockApi({ "GET /x/mes?pagina=1&registros=50&anuladas=1": { items: [ITEM] } });
    expect(await run([])).toEqual({
      cuit: "20123456789",
      count: "1 compras in mes, page 1",
      compras: [
        {
          id: "7",
          fecha: "2026-09-17",
          factura: "FA-0001-00000001",
          proveedor: "Estudio SRL",
          cuit: "30712345671",
          total: 1500.5,
          cae: "861",
        },
      ],
    });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  });

  test("date range uses entre_fechas; pagina is sent as a row offset; a full page hints the next one", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /x/entre_fechas?pagina=4&registros=3&anuladas=1&fecha_desde=2026-01-01&fecha_hasta=2026-02-01": {
        items: [{}, {}, {}],
      },
    });
    const out = await run(["--desde", "2026-01-01", "--hasta", "2026-01-31", "--pagina", "2", "--registros", "3"]);
    expect(calls).toHaveLength(1);
    expect(out.count).toBe("3 compras in 2026-01-01 to 2026-01-31, page 2");
    expect((out.compras as unknown[])[0]).toEqual({
      id: "",
      fecha: "",
      factura: "",
      proveedor: "",
      cuit: "",
      total: 0,
      cae: "",
    });
    expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
  });

  test("omits rows still marked deleted on a full GET page requested with anuladas", async () => {
    loggedIn();
    mockApi({
      "GET /x/mes?pagina=1&registros=2&anuladas=1": { items: [{ id: 1, eliminado: true }, { id: 2 }] },
    });
    const out = await run(["--registros", "2"]);
    expect(out.compras).toMatchObject([{ id: "2" }]);
    expect(out.help).toEqual(["Run with `--pagina 2` for more"]);
  });

  test("filters deleted pagos locally and still hints the next page when the API page was full", async () => {
    loggedIn();
    mockApi({
      "GET /x/hoy?pagina=1&registros=2": {
        items: [
          { id: 1, eliminado: true },
          { id: 2, eliminado: false },
        ],
      },
      "GET /x/hoy?pagina=3&registros=2": { items: [{ eliminado: true }, { eliminado: true }] },
    });
    const out = await run(["--periodo", "hoy", "--registros", "2"], "pagos");
    expect(out.count).toBe("1 pagos in hoy, page 1");
    expect(out.help).toEqual(["Run with `--pagina 2` for more"]);
    expect(await run(["--periodo", "hoy", "--registros", "2", "--pagina", "2"], "pagos")).toEqual({
      pagos: "0 pagos on page 2 (hoy)",
      help: ["Run with `--pagina 3` for more"],
    });
  });

  test("empty states", async () => {
    loggedIn();
    mockApi({
      "GET /x/hoy?pagina=1&registros=50&anuladas=1": { items: [] },
      "GET /x/hoy?pagina=101&registros=50&anuladas=1": {},
      "GET /x/ayer?pagina=1&registros=50&anuladas=1": new Response("null"),
    });
    expect(await run(["--periodo", "hoy"])).toEqual({ compras: "0 compras in hoy" });
    expect(await run(["--periodo", "hoy", "--pagina", "3"])).toEqual({ compras: "0 compras on page 3 (hoy)" });
    expect(await run(["--periodo", "ayer"])).toEqual({ compras: "0 compras in ayer" });
  });

  test("--desde and --hasta go together, hinting a full range", async () => {
    loggedIn();
    mockApi({});
    const e = await expectAxiError(
      run(["--hasta", "2026-01-31"]),
      "VALIDATION_ERROR",
      "--desde and --hasta go together",
    );
    expect(e.suggestions).toEqual(["sosc-axi compras --desde 2026-01-01 --hasta 2026-01-31"]);
  });

  test.each([
    [["--periodo", "anio"], "--periodo must be one of hoy, ayer, semana, mes, mes_anterior"],
    [["--periodo", "mes", "--desde", "2026-01-01"], "not both"],
    [["--desde", "2026-01-01"], "--desde and --hasta go together"],
    [["--desde", "01/01/2026", "--hasta", "2026-01-31"], "--desde must be AAAA-MM-DD"],
    [["--desde", "2026-02-01", "--hasta", "2026-02-30"], "--hasta must be AAAA-MM-DD"],
    [["--pagina", "0"], "--pagina must be a positive integer"],
    [["--registros", "x"], "--registros must be a positive integer"],
    [["--registros", "01"], "--registros must be a positive integer"],
    [["--registros", "1x"], "--registros must be a positive integer"],
  ])("rejects %p before calling the API", async (args, message) => {
    loggedIn();
    const calls = mockApi({});
    await expectAxiError(run(args), "VALIDATION_ERROR", message);
    expect(calls).toEqual([]);
  });
});

describe("listado consulta", () => {
  const search = (args: string[]) =>
    listado({
      command: "ventas",
      party: "cliente",
      args,
      flags: { modo: { type: "string" } },
      path: (p) => `/x/${p}`,
      consulta: { path: "/c", tipos: ["F", "NC"] },
    }) as Promise<Record<string, unknown>>;

  test("filters POST to consulta with the dates, row-offset paging and counterparty rows", async () => {
    loggedIn();
    const calls = mockApi({
      "POST /c?pagina=3&registros=2": {
        items: [
          { id: 1, cliente: { cuit: "20", clipro: "Ana" } },
          { id: 2, eliminado: true },
        ],
      },
    });
    const out = await search([
      ...["--desde", "2026-01-01", "--hasta", "2026-06-30", "--pagina", "2", "--registros", "2"],
      ...["--numero", "100-110", "--puntoventa", "5,6", "--tipo", "F,NC", "--cliente", "582660"],
    ]);
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
    expect(calls[0]!.body).toEqual({
      fecha_desde: "2026-01-01",
      fecha_hasta: "2026-06-30",
      numero_desde: 100,
      numero_hasta: 110,
      sucursal: [5, 6],
      tipo_factura: ["F", "NC"],
      idclipro: [582660],
    });
    expect(out.count).toBe("1 ventas in 2026-01-01 to 2026-06-30, page 2");
    expect(out.ventas).toMatchObject([{ cliente: "Ana", cuit: "20" }]);
    expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
  });

  test("without --desde/--hasta searches this month; one --numero is both ends", async () => {
    loggedIn();
    setSystemTime(new Date(2026, 9, 22, 12));
    try {
      const calls = mockApi({ "POST /c?pagina=1&registros=50": { items: [] } });
      expect(await search(["--numero", "7"])).toEqual({ ventas: "0 ventas in 2026-10-01 to 2026-10-22" });
      expect(calls[0]!.body).toEqual({
        fecha_desde: "2026-10-01",
        fecha_hasta: "2026-10-22",
        numero_desde: 7,
        numero_hasta: 7,
      });
    } finally {
      setSystemTime();
    }
  });

  test.each([
    [
      ["--tipo", "F", "--periodo", "hoy"],
      "--periodo can't be combined with --numero, --puntoventa, --tipo or --cliente",
    ],
    [["--cliente", "1", "--modo", "facturas"], "--modo can't be combined"],
    [["--numero", "1-x"], "--numero must be <n> or <desde>-<hasta>"],
    [["--numero", "x7"], "--numero must be <n> or <desde>-<hasta>"],
    [["--puntoventa", "5,"], "--puntoventa must be a positive integer"],
    [["--tipo", "ND"], "--tipo must be one of F, NC"],
    [["--cliente", "0"], "--cliente must be a positive integer"],
    [["--tipo", ""], "--tipo must be one of F, NC"],
    [["--puntoventa", ""], "--puntoventa must be a positive integer"],
    [["--cliente", ""], "--cliente must be a positive integer"],
  ])("rejects %p before calling the API", async (args, message) => {
    loggedIn();
    const calls = mockApi({});
    await expectAxiError(search(args), "VALIDATION_ERROR", message);
    expect(calls).toEqual([]);
  });

  test("clashes hint at --desde/--hasta", async () => {
    loggedIn();
    mockApi({});
    const e = await expectAxiError(search(["--tipo", "F", "--periodo", "hoy"]), "VALIDATION_ERROR");
    expect(e.suggestions).toEqual(["Use --desde/--hasta for the dates"]);
  });

  test("listings without consulta have no filter flags", async () => {
    loggedIn();
    await expectAxiError(run(["--numero", "1"]), "VALIDATION_ERROR", "unknown flag --numero");
  });
});

describe("detalle", () => {
  const view = (args: string[]) =>
    detalle({ command: "compras", party: "proveedor", base: "/compra", args }) as Promise<Record<string, unknown>>;
  const DETALLE = {
    cabecera: {
      id: 9,
      fecha: "2026-09-17T03:00:00.000Z",
      clipro: "TELECOM ",
      cuit: "30639453738",
      fcncnd: "F",
      letra: "A",
      puntoventa: 471,
      numero: 2162725,
      cae: "863",
      cuenta: "Comunicaciones",
      centrocosto: "General",
      memo: null,
    },
    imputaciones: [
      {
        cuenta: "Otros",
        identificador: "percepcionotra",
        alicuota: 0,
        montodebe: 34806.27,
        montohaber: -34806.27,
        iva_debe: 0,
        iva_haber: 0,
      },
    ],
    productos: [],
  };

  test("maps the header and keeps both sides of each imputacion; empty memo and productos are omitted", async () => {
    loggedIn();
    const calls = mockApi({ "GET /compra/detalle/9": DETALLE });
    expect(await view(["9"])).toEqual({
      id: "9",
      fecha: "2026-09-17",
      factura: "FA-0471-02162725",
      proveedor: "TELECOM",
      cuit: "30639453738",
      cae: "863",
      cuenta: "Comunicaciones",
      centrocosto: "General",
      imputaciones: [
        {
          cuenta: "Otros",
          concepto: "percepcionotra",
          alicuota: 0,
          debe: 34806.27,
          haber: -34806.27,
          iva_debe: 0,
          iva_haber: 0,
        },
      ],
    });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  });

  test("includes memo and productos when present; tolerates a bare response", async () => {
    loggedIn();
    mockApi({
      "GET /compra/detalle/9": {
        cabecera: { memo: "nota" },
        productos: [{ codigo: "0001", producto: "X", cantidad: 2, unitario: "5.5", alicuota: 21 }],
      },
      "GET /compra/detalle/8": {},
    });
    const out = await view(["9"]);
    expect(out.memo).toBe("nota");
    expect(out.productos).toEqual([{ codigo: "0001", producto: "X", cantidad: 2, unitario: 5.5, alicuota: 21 }]);
    const bare = {
      id: "8",
      fecha: "",
      factura: "-0000-00000000",
      proveedor: "",
      cuit: "",
      cae: "",
      cuenta: "",
      centrocosto: "",
      imputaciones: [],
    };
    expect(await view(["8"])).toEqual(bare);
    mockApi({ "GET /compra/detalle/8": new Response("null") });
    expect(await view(["8", "--usuario", "ana@x.com"])).toEqual(bare);
  });

  test("names the subcommand in flag errors", async () => {
    await expectAxiError(view(["8", "--x"]), "VALIDATION_ERROR", "unknown flag --x for `compras view`");
  });

  test("unknown id is NOT_FOUND; other API errors pass through", async () => {
    loggedIn();
    mockApi({
      "GET /compra/detalle/1": { error: "Error: Imposible cargar detalles de la venta" },
      "GET /compra/detalle/2": { error: "Error: otra cosa" },
    });
    const e = await expectAxiError(view(["1"]), "NOT_FOUND", "compras 1 not found");
    expect(e.suggestions).toEqual(["Run `sosc-axi compras` to list ids"]);
    await expectAxiError(view(["2"]), "API_ERROR", "otra cosa");
    mockApi({ "GET /compra/detalle/3": new Response('{"error":"Imposible cargar"}', { status: 401 }) });
    await expectAxiError(view(["3"]), "AUTH_REQUIRED", "Imposible cargar");
  });

  test.each([[[]], [["abc"]], [["12a"]], [["a12"]]])("requires a numeric id (%p)", async (args) => {
    const e = await expectAxiError(view(args), "VALIDATION_ERROR", "numeric compras id is required");
    expect(e.suggestions).toEqual(["sosc-axi compras view <id>", "Run `sosc-axi compras` to list ids"]);
  });
});

describe("periodoFiscal", () => {
  test("defaults to the whole current year (mes 00)", () => {
    const year = String(new Date().getFullYear());
    expect(periodoFiscal({})).toEqual({ ejercicio: year, query: `anio=${year}&mes=00`, when: year });
  });

  test("--mes narrows to one month of the ejercicio; --anio picks its calendar year", () => {
    expect(periodoFiscal({ ejercicio: "2025", mes: "09" })).toEqual({
      ejercicio: "2025",
      query: "anio=2025&mes=09",
      when: "2025-09",
    });
    expect(periodoFiscal({ ejercicio: "2025", anio: "2026", mes: "01" }).query).toBe("anio=2026&mes=01");
  });

  test.each([
    [{ ejercicio: "26" }, "--ejercicio must be AAAA"],
    [{ anio: "abcd" }, "--anio must be AAAA"],
    [{ ejercicio: "20261" }, "--ejercicio must be AAAA"],
    [{ ejercicio: "x2026" }, "--ejercicio must be AAAA"],
    [{ mes: "011" }, "--mes must be MM (01-12)"],
    [{ mes: "101" }, "--mes must be MM (01-12)"],
    [{ ejercicio: "2025", anio: "2026" }, "--anio requires --mes"],
    [{ mes: "9" }, "--mes must be MM (01-12)"],
    [{ mes: "13" }, "--mes must be MM (01-12)"],
    [{ mes: "00" }, "--mes must be MM (01-12)"],
  ])("rejects %p", async (values, message) => {
    await expectAxiError(
      Promise.resolve().then(() => periodoFiscal(values)),
      "VALIDATION_ERROR",
      message,
    );
  });
});

test("nextDay crosses month, year and leap-day boundaries", () => {
  expect(["2026-01-31", "2026-12-31", "2028-02-28", "2026-02-28"].map(nextDay)).toEqual([
    "2026-02-01",
    "2027-01-01",
    "2028-02-29",
    "2026-03-01",
  ]);
});

describe("write plumbing", () => {
  const create = (body: Record<string, unknown>) =>
    createComprobante({
      path: "/asiento",
      noun: "asiento",
      body,
      idKeys: ["idasiento", "id"],
      check: "Run `sosc-axi asientos` to check",
      token: "jwtc-11",
      usuario: "ana@x.com",
    });

  test("readBody requires --file and names the noun when the JSON is not one object", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "body-")), "a.json");
    writeFileSync(file, "[]");
    expect(() => readBody(file, "asiento", "x")).toThrow("must hold a JSON object (one asiento)");
    writeFileSync(file, '{"a":1}');
    expect(readBody(file, "asiento", "x")).toEqual({ a: 1 });
    expect(() => readBody(undefined, "asiento", "x")).toThrow("--file is required");
    const e = await expectAxiError(
      Promise.resolve().then(() => readBody(undefined, "asiento", "sosc-axi asientos create --file a.json")),
      "VALIDATION_ERROR",
    );
    expect(e.suggestions).toEqual(["sosc-axi asientos create --file a.json"]);
  });

  test("readBody - reads stdin", () => {
    const src = fileURLToPath(new URL("../src/comprobantes.ts", import.meta.url));
    const p = Bun.spawnSync(
      [
        "bun",
        "-e",
        `import { readBody } from ${JSON.stringify(src)}; console.log(JSON.stringify(readBody("-", "x", "y")))`,
      ],
      { stdin: Buffer.from('{"a":1}') },
    );
    expect(p.stdout.toString().trim()).toBe('{"a":1}');
  });

  test("createComprobante PUTs the body and reads the first numeric id key", async () => {
    const calls = mockApi({ "PUT /asiento": { idasiento: "x", id: 42 } });
    expect(await create({ fecha: "2026-01-01" })).toEqual({ id: "42", res: { idasiento: "x", id: 42 } });
    mockApi({ "PUT /asiento": { idasiento: "4x", id: 43 } });
    expect((await create({})).id).toBe("43");
    mockApi({ "PUT /asiento": { idasiento: "x4", id: 44 } });
    expect((await create({})).id).toBe("44");
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/asiento", body: { fecha: "2026-01-01" } });
  });

  test("createComprobante without an id in the answer says it may exist; retry hint only with a uniqueid", async () => {
    mockApi({ "PUT /asiento": {} });
    const e = await expectAxiError(create({}), "API_ERROR", "PUT /asiento answered without a asiento id");
    expect(e.suggestions).toEqual(["Run `sosc-axi asientos` to check"]);
    const u = await expectAxiError(create({ uniqueid: "u-1" }), "API_ERROR");
    expect(u.suggestions.join()).toContain('"uniqueid": "u-1" in the JSON so the asiento is not created twice');
  });

  test("createComprobante turns negative ids, also with an API error, into definite errors without retry hints", async () => {
    for (const [res, msg] of [
      [{ id: -1 }, /PUT \/asiento rejected by the API \(id -1\): uniqueid already exists$/],
      [{ id: -4 }, /duplicate tipo/],
      [{ id: -14, error: "Error: idcomprobante inválido" }, /idcomprobante is invalid/],
      [{ id: -9 }, /\(id -9\): unknown reason$/],
      [{ id: -9, error: "Error: fecha anterior al corte" }, /\(id -9\): unknown reason$/],
    ] as const) {
      mockApi({ "PUT /asiento": res });
      const e = await expectAxiError(create({ uniqueid: "u-1" }), "API_ERROR", msg);
      expect(e.suggestions).toEqual([]);
    }
    mockApi({ "PUT /asiento": { id: 0 } });
    await expectAxiError(create({}), "API_ERROR", "answered without a asiento id");
  });

  test("writeComprobante succeeds only on a positive id", async () => {
    const write = () => writeComprobante("/asiento/5", { method: "DELETE", token: "t" });
    mockApi({ "DELETE /asiento/5": { id: 5 } });
    expect(await write()).toBeUndefined();
    for (const [res, msg] of [
      [{ id: -14, error: "Error: idcomprobante inválido" }, "DELETE /asiento/5 rejected by the API (id -14)"],
      [{ id: 0 }, "DELETE /asiento/5 answered without an id"],
      [{ ok: true }, "answered without an id"],
      [null, "answered without an id"],
    ] as const) {
      mockApi({ "DELETE /asiento/5": res });
      const e = await expectAxiError(write(), "API_ERROR", msg);
      expect(e.suggestions).toEqual(res?.id === -14 ? [] : ["Check it in the same CUIT before retrying"]);
    }
    mockApi({ "DELETE /asiento/5": { error: "Error: tiene CAE" } });
    await expectAxiError(write(), "API_ERROR", "tiene CAE");
    mockApi({ "DELETE /asiento/5": new Response(JSON.stringify({ id: -1 }), { status: 401 }) });
    await expectAxiError(write(), "AUTH_REQUIRED");
    for (const status of [202, 504]) {
      mockApi({
        "DELETE /asiento/5": new Response(JSON.stringify({ id: -1, error: "Error: Timeout" }), { status }),
      });
      const t = await expectAxiError(write(), "API_ERROR", "SOS Contador: Timeout");
      expect(t.suggestions).toEqual(["The change may have gone through: check it before retrying"]);
    }
  });

  test("validCuit checks the AFIP check digit; nonFinite finds nested Infinity", () => {
    expect(validCuit("50000000016")).toBe(true);
    expect(validCuit(20123456789)).toBe(false);
    expect(validCuit(null)).toBe(false);
    expect(validCuit("20000000060")).toBe(true);
    expect(validCuit("500000000160")).toBe(false);
    expect(nonFinite({ a: [1, Number.POSITIVE_INFINITY], b: { c: Number.NaN } })).toEqual(["a[1]", "b.c"]);
  });
});

test("amount takes numbers and decimal strings only", () => {
  expect(amount("100.00")).toBe(100);
  expect(amount(["5"])).toBeNaN();
  expect(amount("1e3")).toBeNaN();
});

describe("asientoDetalle", () => {
  test("sends the token; unknown ids are NOT_FOUND, other errors pass through", async () => {
    const calls = mockApi({
      "GET /asiento/detalle/1": { cabecera: { id: 1 } },
      "GET /asiento/detalle/2": { error: "Error: Imposible cargar detalles del asiento" },
      "GET /asiento/detalle/3": new Response('{"error":"Imposible cargar"}', { status: 401 }),
    });
    expect(await asientoDetalle("1", "cobros", "jwtc-11", "ana@x.com")).toEqual({ cabecera: { id: 1 } });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
    const e = await expectAxiError(asientoDetalle("2", "cobros", "t", "u"), "NOT_FOUND", "cobro 2 not found");
    expect(e.suggestions).toEqual(["Run `sosc-axi cobros` to list ids"]);
    await expectAxiError(asientoDetalle("3", "cobros", "t", "u"), "AUTH_REQUIRED");
  });
});

describe("asientoProblems and asientoBody", () => {
  const body = {
    fecha: "2026-10-08",
    imputaciones: [
      { cuid: 310, fd: "25000.50" },
      { cuid: "301", fh: 25000.5, pf: "untouched" },
    ],
  };

  test("accepts a balanced body and lists every problem of a bad one", () => {
    expect(asientoProblems(body)).toEqual([]);
    expect(asientoProblems({ fecha: "x", memo: 1, idcentrocosto: "a", imputaciones: [{ cuid: 1, fd: 1 }] })).toEqual([
      "fecha must be AAAA-MM-DD",
      "memo must be a string",
      "idcentrocosto must be a numeric id",
      "imputaciones must be an array of at least 2",
      "debe 1 and haber 0 must match",
    ]);
    const memo = (m: unknown) => ({
      ...body,
      imputaciones: [{ ...body.imputaciones[0], memo: m }, body.imputaciones[1]],
    });
    expect(asientoProblems(memo({ note: "bank ref" }))).toEqual(["imputaciones[0].memo must be a string"]);
    expect(asientoProblems(memo(null))).toEqual([]);
    expect(asientoProblems(memo("bank ref"))).toEqual([]);
  });

  test("the body of a detalle passes validation", () => {
    const out = asientoBody({
      cabecera: { fecha: "2026-10-08T03:00:00.000Z", memo: null },
      imputaciones: [
        { idcuenta: 310, montodebe: 1, montohaber: 0 },
        { idcuenta: "301", montodebe: 0, montohaber: 1 },
      ],
    });
    expect(out).toEqual({
      fecha: "2026-10-08",
      memo: "",
      imputaciones: [
        { cuid: 310, fd: 1, fh: 0 },
        { cuid: 301, fd: 0, fh: 1 },
      ],
    });
    expect(asientoProblems(out)).toEqual([]);
  });

  test("refuses a detalle with sub-cent amounts", () => {
    expect(() =>
      asientoBody({
        imputaciones: [
          { idcuenta: 310, cuenta: "Caja", montodebe: 14519999.9977, montohaber: 0 },
          { idcuenta: 301, montodebe: 0, montohaber: "0.0001" },
          { idcuenta: 302, montodebe: 0, montohaber: 14519999.99 },
        ],
      }),
    ).toThrow("amounts with more than 2 decimals: imputaciones[0] (Caja) 14519999.9977; imputaciones[1] (301) 0.0001");
  });
});
