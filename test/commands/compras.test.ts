import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compras } from "../../src/commands/compras.ts";
import { facturaProblems } from "../../src/comprobantes.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

test("lists purchases of the month, naming the proveedor", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /compra/listado/mes?pagina=1&registros=50&anuladas=1": {
      items: [{ id: 1, clipro: { clipro: "TELECOM" } }],
    },
  });
  const out = (await compras.run([], undefined)) as { compras: Record<string, unknown>[] };
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  expect(out.compras[0]!.proveedor).toBe("TELECOM");
});

test.each([
  [["--periodo", "mes"], "/compra/listado/mes?pagina=1&registros=50&anuladas=1&idclipro=82"],
  [
    ["--desde", "2026-01-01", "--hasta", "2026-01-31", "--pagina", "2"],
    "/compra/listado/entre_fechas?pagina=51&registros=50&anuladas=1&fecha_desde=2026-01-01&fecha_hasta=2026-02-01&idclipro=82",
  ],
])("lists purchases for one proveedor with %j", async (args, path) => {
  loggedIn();
  mockApi({ [`GET ${path}`]: { items: [{ id: 82 }] } });
  expect(await compras.run(["--proveedor", "82", ...args], undefined)).toMatchObject({ compras: [{ id: "82" }] });
});

test("searches multiple proveedores through consulta", async () => {
  loggedIn();
  const calls = mockApi({ "POST /compra/consulta?pagina=1&registros=50": { items: [] } });
  await compras.run(["--proveedor", "82,83"], undefined);
  expect(calls[0]!.body).toMatchObject({ idclipro: [82, 83] });
  await expectAxiError(
    compras.run(["--periodo", "mes", "--proveedor", "82,83"], undefined),
    "VALIDATION_ERROR",
    "--periodo can't be combined",
  );
});

test("rejects a nonnumeric proveedor on the listing", async () => {
  await expectAxiError(
    compras.run(["--periodo", "mes", "--proveedor", "x"], undefined),
    "VALIDATION_ERROR",
    "--proveedor must be a positive integer",
  );
});

test("filters search /compra/consulta by proveedor and tipo R or C", async () => {
  loggedIn();
  const calls = mockApi({ "POST /compra/consulta?pagina=1&registros=50": { items: [{ id: 1 }] } });
  await compras.run(
    ["--proveedor", "8769368", "--tipo", "R,C", "--desde", "2026-01-01", "--hasta", "2026-01-31"],
    undefined,
  );
  expect(calls[0]!.body).toMatchObject({ idclipro: [8769368], tipo_factura: ["R", "C"] });
});

test("has no --modo flag", async () => {
  loggedIn();
  await expectAxiError(compras.run(["--modo", "facturas"], undefined), "VALIDATION_ERROR", "unknown flag --modo");
});

test("surfaces API errors", async () => {
  loggedIn();
  mockApi({ "GET /compra/listado/mes?pagina=1&registros=50&anuladas=1": { error: "Error: Período no válido" } });
  await expectAxiError(compras.run([], undefined), "API_ERROR", "Período no válido");
});

const run = (args: string[]) => compras.run(args, undefined) as Promise<Record<string, unknown>>;
const asiento = (op: number, fechabaja: string | null = null) => ({ cabecera: { idtipo_operacion: op, fechabaja } });
const file = (body: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "compra-")), "compra.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
};

/** A factura C like the one live-tested on 998255193. */
const COMPRA = {
  fecha: "2026-12-11",
  fechaiva: "2026-12-11",
  idclipro: 27181700,
  idcuenta: 38331155,
  fcncnd: "F",
  letra: "C",
  puntoventa: 99,
  numero: 999001,
  idcentrocosto: 51106,
  memo: "sosc-axi test",
  uniqueid: "u-1",
  imputaciones: [{ imputa: [{ i: "nogravado", a: 0, v: 1 }], cuid: 38331155 }],
};

/** /compra/detalle of a nota de débito with percepciones booked on both sides, and a -0.02 rounding row. */
const DETALLE = {
  cabecera: {
    id: 938962742,
    fecha: "2026-09-25T03:00:00.000Z",
    idclipro: 5197030,
    clipro: "X",
    fcncnd: "D",
    letra: "A",
    puntoventa: 3,
    numero: 120,
    idcuenta: 24913054,
    idcentrocosto: 51106,
    idprovinciaiibb: 19,
    memo: "",
    referencia: null,
    descuento: null,
  },
  imputaciones: [
    { identificador: "neto", alicuota: 10.5, montodebe: 13404.9, montohaber: 0, idcuenta: 24913054 },
    { identificador: "percepcionotra", alicuota: 0, montodebe: 536.2, montohaber: -536.2, idcuenta: 14389675 },
    { identificador: "percepcionotra", alicuota: 0, montodebe: -0.02, montohaber: 0.02, idcuenta: 14389675 },
  ],
  productos: [],
};

const PRODUCTO = {
  id: 91,
  idproducto: 401,
  idunidad: 7,
  idcuenta: 24913054,
  cantidad: 2,
  unitario: 1.23,
  alicuota: 21,
};
const NETO_PRODUCTO = { identificador: "neto", alicuota: 21, montodebe: 2.46, montohaber: 0, idcuenta: 24913054 };

describe("view", () => {
  test("shows one compra, and the date of a deleted one", async () => {
    loggedIn();
    mockApi({
      "GET /compra/detalle/931760031": { cabecera: { id: 931760031, clipro: "X" } },
      "GET /asiento/detalle/931760031": asiento(4),
      "GET /compra/detalle/5": { cabecera: { id: 5 } },
      "GET /asiento/detalle/5": asiento(4, "2026-12-11T04:51:57.540Z"),
    });
    const out = await run(["view", "931760031"]);
    expect(out.proveedor).toBe("X");
    expect(out.deleted).toBeUndefined();
    expect((await run(["view", "5"])).deleted).toBe("2026-12-11");
  });

  const body = async (detalle: unknown) => {
    loggedIn();
    mockApi({ "GET /compra/detalle/5": detalle });
    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      expect(await compras.run(["view", "5", "--body"], undefined)).toBe("");
      return JSON.parse(String(stdout.mock.calls[0]![0]));
    } finally {
      stdout.mockRestore();
    }
  };

  test("--body groups the imputaciones by cuenta and passes validation", async () => {
    const out = await body(DETALLE);
    expect(out).toEqual({
      fecha: "2026-09-25",
      fechaiva: "2026-09-25",
      idclipro: "5197030",
      fcncnd: "D",
      letra: "A",
      puntoventa: 3,
      numero: 120,
      idcuenta: "24913054",
      idcentrocosto: "51106",
      idprovinciaiibb: "19",
      memo: "",
      referencia: "",
      imputaciones: [
        { imputa: [{ i: "neto", a: 10.5, v: 13404.9, cuid: "24913054" }], cuid: "24913054" },
        {
          imputa: [
            { i: "percepcionotra", a: 0, v: 536.2, cuid: "14389675" },
            { i: "percepcionotra", a: 0, v: -0.02, cuid: "14389675" },
          ],
          cuid: "14389675",
        },
      ],
    });
    expect(facturaProblems(out, "compra")).toEqual([]);
  });

  test("--body of a nota de crédito takes the haber side, and keeps descuento", async () => {
    const out = await body({
      cabecera: { ...DETALLE.cabecera, fcncnd: "C", descuento: 5 },
      imputaciones: [{ identificador: "neto", alicuota: 21, montodebe: 0, montohaber: 100, idcuenta: 1 }],
    });
    expect(out.imputaciones).toEqual([{ imputa: [{ i: "neto", a: 21, v: 100, cuid: "1" }], cuid: "1" }]);
    expect(out.descuento).toBe(5);
  });

  test("--body without products rounds amounts and leaves invalid rows editable", async () => {
    const out = await body({
      ...DETALLE,
      imputaciones: [
        { ...NETO_PRODUCTO, montodebe: 1.234 },
        { ...NETO_PRODUCTO, montodebe: 0, montohaber: -1.236 },
        { ...NETO_PRODUCTO, montodebe: 0, alicuota: 7 },
      ],
    });
    expect(out.imputaciones).toEqual([
      {
        cuid: "24913054",
        imputa: [
          { i: "neto", a: 21, v: 1.23, cuid: "24913054" },
          { i: "neto", a: 21, v: -1.24, cuid: "24913054" },
          { i: "neto", a: 7, v: 0, cuid: "24913054" },
        ],
      },
    ]);
    await expectAxiError(
      run(["update", "5", "--file", file(out), "--dry-run"]),
      "VALIDATION_ERROR",
      "a must be one of",
    );
  });

  test("--body of a detailed nota de crédito passes create validation without rebooking its neto", async () => {
    const out = await body({
      cabecera: { ...DETALLE.cabecera, fcncnd: "C" },
      productos: [PRODUCTO],
      imputaciones: [{ ...NETO_PRODUCTO, montodebe: 0, montohaber: 2.46 }],
    });
    expect(out.productos).toEqual([{ id: 401, u: 7, cuid: "24913054", fc: 2, fu: 1.23, fa: 21 }]);
    expect(out.imputaciones).toEqual([]);
    expect((await run(["create", "--file", file(out), "--dry-run"])).body).toMatchObject(out);
  });

  test("--body sends products and separate bookings on the same cuenta through update", async () => {
    const out = await body({
      ...DETALLE,
      productos: [PRODUCTO, { ...PRODUCTO, idproducto: "402", cantidad: "1.15", unitario: "49.8", alicuota: "21" }],
      imputaciones: [
        NETO_PRODUCTO,
        { ...NETO_PRODUCTO, montodebe: 57.27, alicuota: 0 },
        { ...NETO_PRODUCTO, montodebe: 57.27 },
        NETO_PRODUCTO, // Separately entered neto with the same cuenta, rate and amount as a generated row.
        ...DETALLE.imputaciones,
      ],
    });
    expect(out.productos).toEqual([
      { id: 401, u: 7, cuid: "24913054", fc: 2, fu: 1.23, fa: 21 },
      { id: 402, u: 7, cuid: "24913054", fc: 1.15, fu: 49.8, fa: 21 },
    ]);
    expect(out.imputaciones).toEqual([
      {
        cuid: "24913054",
        imputa: [
          { i: "neto", a: 0, v: 57.27, cuid: "24913054" },
          { i: "neto", a: 21, v: 2.46, cuid: "24913054" },
          { i: "neto", a: 10.5, v: 13404.9, cuid: "24913054" },
        ],
      },
      {
        cuid: "14389675",
        imputa: [
          { i: "percepcionotra", a: 0, v: 536.2, cuid: "14389675" },
          { i: "percepcionotra", a: 0, v: -0.02, cuid: "14389675" },
        ],
      },
    ]);
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(4), "PUT /compra/5": { id: 5 } });
    await run(["update", "5", "--file", file(out)]);
    expect(calls[1]).toMatchObject({ method: "PUT", body: out });
  });

  test.each([
    [{ idproducto: undefined }, "idproducto"],
    [{ idunidad: undefined }, "idunidad"],
    [{ idcuenta: null }, "idcuenta"],
    [{ cantidad: null }, "cantidad"],
    [{ unitario: "invalid" }, "unitario"],
    [{ alicuota: null }, "alicuota"],
  ])("--body refuses a product with unrecoverable fields: %j", async (patch, field) => {
    loggedIn();
    mockApi({ "GET /compra/detalle/5": { ...DETALLE, productos: [{ ...PRODUCTO, ...patch }] } });
    await expectAxiError(run(["view", "5", "--body"]), "VALIDATION_ERROR", field);
  });

  test.each([
    [[{ ...NETO_PRODUCTO, montodebe: 2.461 }], PRODUCTO, "could not match each product"],
    [
      [{ ...NETO_PRODUCTO, montodebe: 100_000_000_000_000.02 }],
      { ...PRODUCTO, cantidad: 1, unitario: 100_000_000_000_000 },
      "could not match each product",
    ],
    [[NETO_PRODUCTO, { ...NETO_PRODUCTO, montodebe: 1.234 }], PRODUCTO, "at most 2 decimals"],
  ])("--body refuses lossy reconciliation of %j", async (imputaciones, producto, reason) => {
    loggedIn();
    mockApi({ "GET /compra/detalle/5": { ...DETALLE, productos: [producto], imputaciones } });
    await expectAxiError(run(["view", "5", "--body"]), "VALIDATION_ERROR", reason);
  });

  test("--body of an unknown id is NOT_FOUND; other errors pass through", async () => {
    loggedIn();
    mockApi({
      "GET /compra/detalle/1": { error: "Error: Imposible cargar detalles de la compra" },
      "GET /compra/detalle/2": { error: "Error: boom" },
    });
    await expectAxiError(run(["view", "1", "--body"]), "NOT_FOUND", "compra 1 not found");
    await expectAxiError(run(["view", "2", "--body"]), "API_ERROR", "boom");
  });

  test("--body still prints editable JSON for an empty detail response", async () => {
    expect(await body(null)).toMatchObject({ fecha: "", imputaciones: [] });
  });
});

describe("validation", () => {
  test("accepts the live-tested body, a recibo with punto de venta 0 and string amounts", () => {
    expect(facturaProblems(COMPRA, "compra")).toEqual([]);
    const recibo = { ...COMPRA, fcncnd: "R", letra: "O", puntoventa: 0 };
    expect(
      facturaProblems(
        { ...recibo, imputaciones: [{ imputa: [{ i: "neto", a: "21", v: "-0.02" }], cuid: "1" }] },
        "compra",
      ),
    ).toEqual([]);
  });

  test.each([
    [{ fcncnd: "NC" }, "fcncnd must be one of F, C, D, R"],
    [{ letra: "X" }, "letra must be one of A, B, C, E, M, O"],
    [{ puntoventa: -1 }, "puntoventa must be a non-negative integer"],
    [{ numero: undefined }, "numero must be a positive integer"],
    [{ fechaiva: undefined }, "fechaiva must be AAAA-MM-DD"],
    [{ fecha: "2026-02-30" }, "fecha must be AAAA-MM-DD"],
    [{ idcuenta: "x" }, "idcuenta must be a numeric id"],
    [{ productos: [{ fc: 1, fu: 1, cuid: "x" }] }, "productos[0].cuid must be a cuenta id"],
    [{ imputaciones: [{ imputa: [{ i: "neto", v: 1 }] }] }, "imputaciones[0].cuid must be a cuenta id"],
    [{ imputaciones: [{ cuid: 1 }] }, "imputaciones[0].imputa must be an object or a non-empty array"],
    [{ imputaciones: [{ cuid: 1, imputa: [] }] }, "imputaciones[0].imputa must be an object or a non-empty array"],
    [
      { imputaciones: [{ cuid: 1, imputa: { i: "neto", v: 0 } }] },
      "imputaciones[0].imputa.v must be a non-zero amount",
    ],
    [{ imputaciones: [{ cuid: 1, imputa: [1] }] }, "imputaciones[0].imputa[0] must be an object"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ v: 1 }] }] }, "imputaciones[0].imputa[0].i must be a concepto"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ i: "neto", a: 7, v: 1 }] }] }, "imputa[0].a must be one of"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ i: "neto", v: 1, cuid: "x" }] }] }, "imputa[0].cuid must be a cuenta id"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ i: "neto", v: 0 }] }] }, "imputa[0].v must be a non-zero amount"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ i: "neto", v: "1,5" }] }] }, "imputa[0].v must be a non-zero amount"],
    [{ imputaciones: [{ cuid: 1, imputa: [{ i: "neto", v: 1.005 }] }] }, "imputa[0].v must have at most 2 decimals"],
  ])("rejects %j", (patch, message) => {
    expect(facturaProblems({ ...COMPRA, ...patch }, "compra").join("; ")).toContain(message);
  });
});

describe("create", () => {
  test.each([
    ["resumida", { imputaciones: [{ cuid: 410, imputa: { i: "neto", a: 21, v: 2000 } }] }],
    ["detallada without a product cuid", { productos: [{ id: 401, u: 7, fc: 2, fu: 1000, fa: 21 }] }],
  ])("accepts the CompraPut %s example", async (_name, lines) => {
    const body = {
      fecha: "2026-10-08",
      fechaiva: "2026-10-08",
      idclipro: 82,
      puntoventa: 3,
      numero: 301,
      letra: "A",
      fcncnd: "F",
      ...lines,
    };
    const out = await run(["create", "--file", file(body), "--dry-run"]);
    expect(out.body).toMatchObject(body);
  });

  test("PUTs /compra with a uniqueid and reports the new id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /compra": { id: 998255193 } });
    const { uniqueid: _, ...rest } = COMPRA;
    const out = await run(["create", "--file", file(rest)]);
    expect(out.compra).toBe("created 998255193");
    expect(calls[0]!.body).toMatchObject({ ...rest, uniqueid: out.uniqueid });
    expect(String(out.uniqueid)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("--dry-run validates and sends nothing", async () => {
    const calls = mockApi({});
    expect(await run(["create", "--file", file(COMPRA), "--dry-run"])).toEqual({
      request: "PUT /compra (dry run, nothing sent)",
      body: COMPRA,
    });
    await expectAxiError(
      run(["create", "--file", file({ ...COMPRA, fcncnd: "ND" })]),
      "VALIDATION_ERROR",
      "invalid compra: fcncnd",
    );
    expect(calls).toEqual([]);
  });
});

describe("update and delete", () => {
  test("update PUTs the whole compra after checking it is one", async () => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(4), "PUT /compra/5": { id: 5 } });
    expect((await run(["update", "5", "--file", file(COMPRA)])).compra).toBe("updated 5");
    expect(calls[1]).toMatchObject({ method: "PUT", body: COMPRA });
  });

  test("update --dry-run sends nothing", async () => {
    const calls = mockApi({});
    expect((await run(["update", "5", "--file", file(COMPRA), "--dry-run"])).request).toBe(
      "PUT /compra/5 (dry run, nothing sent)",
    );
    expect(calls).toEqual([]);
  });

  test("delete needs --yes, then DELETEs", async () => {
    loggedIn();
    await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(4), "DELETE /compra/5": { id: 5 } });
    expect(await run(["delete", "5", "--yes"])).toEqual({ compra: "deleted 5" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
  });

  test.each([
    ["update", "PUT"],
    ["delete", "DELETE"],
  ])("%s refuses a negative id answer without a retry hint", async (sub, method) => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/5": asiento(4), [`${method} /compra/5`]: { id: -4 } });
    const args = sub === "update" ? ["update", "5", "--file", file(COMPRA)] : ["delete", "5", "--yes"];
    const e = await expectAxiError(
      run(args),
      "API_ERROR",
      `${method} /compra/5 rejected by the API (id -4): duplicate tipo`,
    );
    expect(e.suggestions).toEqual([]);
  });

  test.each([
    ["update", "--file"],
    ["delete", "--yes"],
  ])("%s refuses ids of another kind", async (sub, flag) => {
    loggedIn();
    const calls = mockApi({ "GET /asiento/detalle/5": asiento(2) });
    const args = flag === "--file" ? [flag, file(COMPRA)] : [flag];
    await expectAxiError(run([sub, "5", ...args]), "VALIDATION_ERROR", "5 is not a compra (idtipo_operacion 2)");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  test("a deleted compra: delete is a no-op, update refuses", async () => {
    loggedIn();
    mockApi({ "GET /asiento/detalle/5": asiento(4, "2026-12-11T04:51:57.540Z") });
    expect(await run(["delete", "5", "--yes"])).toEqual({ compra: "5 already deleted (no-op)" });
    await expectAxiError(run(["update", "5", "--file", file(COMPRA)]), "VALIDATION_ERROR", "compra 5 is deleted");
  });

  test.each([["update"], ["delete"], ["view"]])("%s needs a numeric id", async (sub) => {
    await expectAxiError(run([sub, "x"]), "VALIDATION_ERROR", "numeric compras id");
  });
});
