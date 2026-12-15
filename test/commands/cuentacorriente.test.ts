import { expect, setSystemTime, test } from "bun:test";
import { cuentacorriente } from "../../src/commands/cuentacorriente.ts";
import { type Call, expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

const SALDO = {
  idcomprobante: null,
  idclipro: "25101884",
  fecha: "2025-12-31T03:00:00.000Z",
  clipro: "30712345671 Estudio SRL",
  fcncnd: "",
  letra: "Saldo anterior - Al 31/12/2025",
  sucursal: null,
  numero: null,
  montodebe: 100,
  montohaber: 99.5,
};
const FACTURA = {
  ...SALDO,
  idcomprobante: "766007202",
  fecha: "2026-01-31T03:00:00.000Z",
  fcncnd: "F",
  letra: "A",
  sucursal: 5,
  numero: 102,
  montodebe: 6050000,
  montohaber: null,
};
const COBRO = {
  ...FACTURA,
  idcomprobante: "780649794",
  fcncnd: null,
  letra: "R",
  sucursal: 0,
  numero: 4845,
  montodebe: null,
  montohaber: 5951343.4,
};
const OTRO = { ...SALDO, idclipro: "4857191", clipro: "00000000000 Consumidor Final", montodebe: 0.1, montohaber: 0 };

const query = (call: Call) => Object.fromEntries(new URL(call.path, "http://x").searchParams);

const range = ["--desde", "2026-01-01", "--hasta", "2026-10-22"];

test("lists the balance per cliente, sending the filters as the query", async () => {
  loggedIn();
  const calls = mockApi({ "GET /cuentacorriente/listado": { items: [SALDO, FACTURA, OTRO, COBRO] } });
  expect(await cuentacorriente.run(range, undefined)).toEqual({
    cuit: "20123456789",
    cuentacorriente: "2 clientes in 2026-01-01 to 2026-10-22",
    clientes: [
      {
        clipro: "25101884",
        cuit: "30712345671",
        cliente: "Estudio SRL",
        debe: 6050100,
        haber: 5951442.9,
        saldo: 98657.1,
      },
      { clipro: "4857191", cuit: "00000000000", cliente: "Consumidor Final", debe: 0.1, haber: 0, saldo: 0.1 },
    ],
    saldo: 98657.2,
    help: ["Run `sosc-axi cuentacorriente --clipro <clipro> --desde 2026-01-01 --hasta 2026-10-22` for its movements"],
  });
  expect(calls[0]).toEqual({
    method: "GET",
    path: "/cuentacorriente/listado?CP=C&tipo=T&fechadesde=2026-01-01&fechahasta=2026-10-23",
    auth: "Bearer jwtc-11",
  });
});

test("--centrocosto filters balances and is preserved when viewing movements", async () => {
  loggedIn();
  const calls = mockApi({ "GET /cuentacorriente/listado": { items: [FACTURA] } });
  const filter = ["--centrocosto", "51106"];
  expect(await cuentacorriente.run([...filter, ...range], undefined)).toMatchObject({
    help: [
      "Run `sosc-axi cuentacorriente --centrocosto 51106 --clipro <clipro> --desde 2026-01-01 --hasta 2026-10-22` for its movements",
    ],
  });
  expect(query(calls[0]!)).toMatchObject({ idcentrocosto: "51106" });
  await cuentacorriente.run([...filter, "--clipro", "25101884", ...range], undefined);
  expect(query(calls[1]!)).toMatchObject({ idcentrocosto: "51106", idclipro: "25101884" });
});

test("rejects a nonnumeric centrocosto", async () => {
  await expectAxiError(
    cuentacorriente.run(["--centrocosto", "x"], undefined),
    "VALIDATION_ERROR",
    "--centrocosto must be a numeric id",
  );
});

test("--proveedores and --pendientes pick the side and only unmatched movements", async () => {
  loggedIn();
  const calls = mockApi({ "GET /cuentacorriente/listado": { items: [] } });
  expect(await cuentacorriente.run(["--proveedores", "--pendientes", ...range], undefined)).toEqual({
    cuentacorriente: "0 proveedores with pending movements in 2026-01-01 to 2026-10-22",
  });
  expect(query(calls[0]!)).toMatchObject({ CP: "P", tipo: "P" });
});

test("defaults to this year up to today, today included", async () => {
  loggedIn();
  setSystemTime(new Date(2026, 11, 31, 12));
  try {
    const calls = mockApi({ "GET /cuentacorriente/listado": { items: [] } });
    expect(await cuentacorriente.run([], undefined)).toEqual({
      cuentacorriente: "0 clientes with movements in 2026-01-01 to 2026-12-31",
    });
    // The API excludes fechahasta itself.
    expect(query(calls[0]!)).toMatchObject({ fechadesde: "2026-01-01", fechahasta: "2027-01-01" });
  } finally {
    setSystemTime();
  }
});

test("--clipro shows the movements of one party with a running saldo", async () => {
  loggedIn();
  const calls = mockApi({ "GET /cuentacorriente/listado": { items: [SALDO, FACTURA, COBRO] } });
  expect(await cuentacorriente.run(["--clipro", "25101884", ...range], undefined)).toEqual({
    cliente: "Estudio SRL",
    cuit: "30712345671",
    periodo: "2026-01-01 to 2026-10-22",
    movimientos: [
      {
        fecha: "2025-12-31",
        comprobante: "Saldo anterior - Al 31/12/2025",
        id: "",
        debe: 100,
        haber: 99.5,
        saldo: 0.5,
      },
      {
        fecha: "2026-01-31",
        comprobante: "FA-0005-00000102",
        id: "766007202",
        debe: 6050000,
        haber: 0,
        saldo: 6050000.5,
      },
      {
        fecha: "2026-01-31",
        comprobante: "R-0000-00004845",
        id: "780649794",
        debe: 0,
        haber: 5951343.4,
        saldo: 98657.1,
      },
    ],
    saldo: 98657.1,
  });
  expect(query(calls[0]!)).toMatchObject({ idclipro: "25101884" });
});

test("--clipro without movements is an empty state", async () => {
  loggedIn();
  mockApi({ "GET /cuentacorriente/listado": { items: [] } });
  expect(await cuentacorriente.run(["--clipro", "7", ...range], undefined)).toEqual({
    movimientos: "0 movimientos for clipro 7 in 2026-01-01 to 2026-10-22",
  });
});

test("an unknown --clipro is NOT_FOUND (the API answers with a misleading fechadesde error)", async () => {
  loggedIn();
  mockApi({
    "GET /cuentacorriente/listado": {
      error: "Error: TypeError: Cannot read properties of undefined (reading 'fechadesde')",
    },
  });
  const error = await expectAxiError(
    cuentacorriente.run(["--clipro", "1"], undefined),
    "NOT_FOUND",
    "cliente 1 not found for the active CUIT",
  );
  expect(error.suggestions).toEqual(["Run `sosc-axi cuentacorriente` to list clipro ids"]);
  const prov = await expectAxiError(
    cuentacorriente.run(["--proveedores", "--clipro", "1"], undefined),
    "NOT_FOUND",
    "proveedor 1 not found",
  );
  expect(prov.suggestions).toEqual(["Run `sosc-axi cuentacorriente --proveedores` to list clipro ids"]);
  await expectAxiError(cuentacorriente.run([], undefined), "API_ERROR", "fechadesde");
});

test("--clipro passes other API errors through", async () => {
  loggedIn();
  mockApi({ "GET /cuentacorriente/listado": { error: "Error: boom" } });
  await expectAxiError(cuentacorriente.run(["--clipro", "1"], undefined), "API_ERROR", "boom");
  mockApi({ "GET /cuentacorriente/listado": Response.json({ error: "Error: fechadesde" }, { status: 401 }) });
  await expectAxiError(cuentacorriente.run(["--clipro", "1"], undefined), "AUTH_REQUIRED");
});

test("--proveedores --pendientes keys rows by proveedor and keeps both flags in the hint", async () => {
  loggedIn();
  mockApi({ "GET /cuentacorriente/listado": { items: [OTRO] } });
  expect(await cuentacorriente.run(["--proveedores", "--pendientes", ...range], undefined)).toMatchObject({
    proveedores: [{ clipro: "4857191", proveedor: "Consumidor Final" }],
    help: [
      "Run `sosc-axi cuentacorriente --proveedores --pendientes --clipro <clipro> --desde 2026-01-01 --hasta 2026-10-22` for its movements",
    ],
  });
});

test.each([
  ["20123456789  Two spaces ", "20123456789", "Two spaces"],
  ["x20123456789 Prefixed", "", "x20123456789 Prefixed"],
  ["2012345678 Ten digits", "", "2012345678 Ten digits"],
  ["20123456789 Two\nlines", "", "20123456789 Two\nlines"],
  [" Sin CUIT ", "", "Sin CUIT"],
])("splits the CUIT off clipro %p", async (clipro, cuit, nombre) => {
  loggedIn();
  mockApi({ "GET /cuentacorriente/listado": { items: [{ ...OTRO, clipro }] } });
  expect(await cuentacorriente.run(range, undefined)).toMatchObject({ clientes: [{ cuit, cliente: nombre }] });
});

test("an empty response body is an empty state", async () => {
  loggedIn();
  mockApi({ "GET /cuentacorriente/listado": new Response("") });
  expect(await cuentacorriente.run(range, undefined)).toEqual({
    cuentacorriente: "0 clientes with movements in 2026-01-01 to 2026-10-22",
  });
});

test.each([
  [["--clipro", "x"], "--clipro must be a numeric id"],
  [["--clipro", "12a"], "--clipro must be a numeric id"],
  [["--clipro", "a12"], "--clipro must be a numeric id"],
  [["--desde", "01/01/2026"], "--desde must be AAAA-MM-DD"],
  [["--hasta", "2026"], "--hasta must be AAAA-MM-DD"],
  [["--periodo", "mes"], "unknown flag --periodo for `cuentacorriente`"],
])("rejects %p before calling the API", async (args, message) => {
  loggedIn();
  const calls = mockApi({});
  await expectAxiError(cuentacorriente.run(args, undefined), "VALIDATION_ERROR", message);
  expect(calls).toEqual([]);
});

test("a non-numeric --clipro points at the listing", async () => {
  loggedIn();
  const error = await expectAxiError(cuentacorriente.run(["--clipro", "x"], undefined), "VALIDATION_ERROR");
  expect(error.suggestions).toEqual(["Run `sosc-axi cuentacorriente` to list clipro ids"]);
});
