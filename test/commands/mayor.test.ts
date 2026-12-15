import { expect, test } from "bun:test";
import { mayor } from "../../src/commands/mayor.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

const ROW = {
  cuenta: "01.01.01.001.001 CAJA",
  fecha: "2025-09-12T03:00:00.000Z",
  cuit: "00000000000",
  clipro: "Consumidor Final ",
  centrocosto: "General",
  numero: "R-00004821",
  montodebe: 1400000,
  montohaber: 0,
  montosaldo: 1400000,
};

test("lists movements from different cuentas when the code is 0", async () => {
  loggedIn();
  mockApi({
    "GET /mayor/listado/2025?arbol=0&pagina=1&registros=50": {
      items: [ROW, { ...ROW, cuenta: "01.01.02 BANCO" }],
    },
  });
  expect(await mayor.run(["0", "--ejercicio", "2025"], undefined)).toMatchObject({
    movimientos: [{ cuenta: ROW.cuenta }, { cuenta: "01.01.02 BANCO" }],
  });
});

test("lists the movements of one cuenta for the ejercicio", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /mayor/listado/2025?arbol=01.01.01.001.001&pagina=1&registros=50": {
      fechadesde: "2025-01-01T03:00:00.000Z",
      items: [ROW, { ...ROW, cuit: null, montodebe: 0, montohaber: 0.02 }],
    },
  });
  expect(await mayor.run(["01.01.01.001.001", "--ejercicio", "2025"], undefined)).toEqual({
    cuit: "20123456789",
    count: "2 movimientos for cuenta 01.01.01.001.001 in 2025, page 1",
    movimientos: [
      {
        fecha: "2025-09-12",
        cuenta: "01.01.01.001.001 CAJA",
        comprobante: "R-00004821",
        clipro: "Consumidor Final",
        cuit: "00000000000",
        debe: 1400000,
        haber: 0,
      },
      {
        fecha: "2025-09-12",
        cuenta: "01.01.01.001.001 CAJA",
        comprobante: "R-00004821",
        clipro: "Consumidor Final",
        cuit: "",
        debe: 0,
        haber: 0.02,
      },
    ],
  });
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
});

test("lists an inclusive range without an ejercicio, adjusting both API dates", async () => {
  loggedIn();
  mockApi({
    "GET /mayor/listado?arbol=01.01&pagina=3&registros=2&fechadesde=2025-09-13&fechahasta=2026-01-01": {
      items: [ROW, { ...ROW, fecha: "2025-12-31T03:00:00.000Z" }],
    },
  });
  const out = await mayor.run(
    ["01.01", "--desde", "2025-09-12", "--hasta", "2025-12-31", "--pagina", "2", "--registros", "2"],
    undefined,
  );
  expect(out).toMatchObject({
    count: "2 movimientos for cuenta 01.01 in 2025-09-12 to 2025-12-31, page 2",
    movimientos: [{ fecha: "2025-09-12" }, { fecha: "2025-12-31" }],
    help: ["Run with `--pagina 3` for more"],
  });
});

test("pages by row offset, defaults to this year, hints the next page when full", async () => {
  loggedIn();
  const year = new Date().getFullYear();
  mockApi({ [`GET /mayor/listado/${year}?arbol=01.01&pagina=3&registros=2`]: { items: [ROW, ROW] } });
  const out = (await mayor.run(["01.01", "--pagina", "2", "--registros", "2"], undefined)) as { help: string[] };
  expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
});

test("empty pages", async () => {
  loggedIn();
  mockApi({
    "GET /mayor/listado/2025?arbol=01&pagina=1&registros=50": { items: [] },
    "GET /mayor/listado/2025?arbol=01&pagina=51&registros=50": {},
  });
  expect(await mayor.run(["01", "--ejercicio", "2025"], undefined)).toEqual({
    mayor: "0 movimientos for cuenta 01 in 2025",
  });
  expect(await mayor.run(["01", "--ejercicio", "2025", "--pagina", "2"], undefined)).toEqual({
    mayor: "0 movimientos on page 2 (cuenta 01 in 2025)",
  });
});

test("a cuenta the CUIT does not have is NOT_FOUND", async () => {
  loggedIn();
  mockApi({
    "GET /mayor/listado/2025?arbol=99&pagina=1&registros=50": {
      error: "TypeError: Cannot read properties of undefined (reading 'fechadesde')",
    },
  });
  await expectAxiError(mayor.run(["99", "--ejercicio", "2025"], undefined), "NOT_FOUND", "cuenta 99 not found");
});

test("passes other API errors through", async () => {
  loggedIn();
  mockApi({ "GET /mayor/listado/2025?arbol=01&pagina=1&registros=50": { error: "Error: boom" } });
  await expectAxiError(mayor.run(["01", "--ejercicio", "2025"], undefined), "API_ERROR", "boom");
});

test.each([
  [[], "cuenta code is required"],
  [["Caja"], "cuenta code is required"],
  [["01", "--ejercicio", "25"], "--ejercicio must be AAAA"],
  [["01", "--desde", "2025-01-01"], "--desde and --hasta go together"],
  [["01", "--hasta", "2025-01-31"], "--desde and --hasta go together"],
  [
    ["01", "--ejercicio", "2025", "--desde", "2025-01-01", "--hasta", "2025-01-31"],
    "use --ejercicio or --desde/--hasta, not both",
  ],
  [["01", "--desde", "01/01/2025", "--hasta", "2025-01-31"], "--desde must be AAAA-MM-DD"],
])("rejects %p before calling the API", async (args, message) => {
  loggedIn();
  const calls = mockApi({});
  await expectAxiError(mayor.run(args, undefined), "VALIDATION_ERROR", message);
  expect(calls).toEqual([]);
});

test.each([["a1"], ["1a"]])("rejects the cuenta %p with a hint", async (cuenta) => {
  const e = await expectAxiError(mayor.run([cuenta], undefined), "VALIDATION_ERROR", "cuenta code is required");
  expect(e.suggestions).toEqual(["Run `sosc-axi cuentas` to list cuenta codes"]);
});

test.each([
  [["01", "--x"], "unknown flag --x for `mayor`"],
  [["01", "--pagina", "0"], /^--pagina must be a positive integer$/],
  [["01", "--registros", "x"], /^--registros must be a positive integer$/],
])("rejects %p", async (args, message) => {
  await expectAxiError(mayor.run(args, undefined), "VALIDATION_ERROR", message);
});

test("NOT_FOUND hints the cuentas; non-API errors pass through; a null listing is empty", async () => {
  loggedIn();
  mockApi({
    "GET /mayor/listado/2025?arbol=99&pagina=1&registros=50": { error: "reading 'fechadesde'" },
    "GET /mayor/listado/2025?arbol=98&pagina=1&registros=50": new Response(
      JSON.stringify({ error: "reading 'fechadesde'" }),
      { status: 401 },
    ),
    "GET /mayor/listado/2025?arbol=97&pagina=1&registros=50": null,
  });
  const e = await expectAxiError(mayor.run(["99", "--ejercicio", "2025"], undefined), "NOT_FOUND");
  expect(e.suggestions).toEqual(["Run `sosc-axi cuentas` to list cuenta codes"]);
  await expectAxiError(mayor.run(["98", "--ejercicio", "2025"], undefined), "AUTH_REQUIRED");
  expect(await mayor.run(["97", "--ejercicio", "2025"], undefined)).toEqual({
    mayor: "0 movimientos for cuenta 97 in 2025",
  });
});
