import { expect, test } from "bun:test";
import { cuentas } from "../../src/commands/cuentas.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

test("lists cuentas with code, name and rubro, skipping rubro headings", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cuentacontable/listado": {
      items: [
        { id: null, rubro: "01.01.01.", arbol: "01.01.01.000", cuenta: null },
        {
          id: 14389570,
          rubro: "01.01.01.003.Banco",
          arbol: "01.01.01.003.001",
          cuenta: "01.01.01.003.001 Banco Galicia Cta.Cte.Pesos",
        },
      ],
    },
  });
  expect(await cuentas.run([], undefined)).toEqual({
    cuit: "20123456789",
    count: "1 cuentas",
    cuentas: [
      {
        id: "14389570",
        codigo: "01.01.01.003.001",
        cuenta: "Banco Galicia Cta.Cte.Pesos",
        rubro: "Banco",
        tipo: "activo",
      },
    ],
  });
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
});

test("empty chart", async () => {
  loggedIn();
  mockApi({ "GET /cuentacontable/listado": { items: [{ id: null }] } });
  expect(await cuentas.run([], undefined)).toEqual({ cuentas: "0 cuentas" });
});

test("warns when the API returns 500 rows, even if filtering removes them", async () => {
  loggedIn();
  const items = [
    { id: null, rubro: "01.01." },
    ...Array.from({ length: 499 }, (_, id) => ({ id, arbol: "01.01", cuenta: "Caja", rubro: "Fondos" })),
  ];
  mockApi({ "GET /cuentacontable/listado": { items } });
  const help = ["The API returned 500 rows; the list may be truncated"];
  expect(await cuentas.run(["Caja"], undefined)).toMatchObject({ count: "499 cuentas", help });
  expect(await cuentas.run(["nada"], undefined)).toEqual({ cuentas: "0 cuentas matching nada", help });
});

test("does not warn when the API returns fewer than 500 rows", async () => {
  loggedIn();
  mockApi({ "GET /cuentacontable/listado": { items: Array.from({ length: 499 }, () => ({ id: null })) } });
  expect(await cuentas.run([], undefined)).toEqual({ cuentas: "0 cuentas" });
});

const cuenta = (id: number, arbol: string, nombre: string, rubro: string) => ({
  id,
  arbol,
  cuenta: `${arbol} ${nombre}`,
  rubro: `${arbol.slice(0, 13)}${rubro}`,
});
const PLAN = {
  items: [
    cuenta(1, "01.01.01.001.001", "Caja", "Caja"),
    cuenta(2, "02.01.02.005.001", "Tarjeta Crédito a Pagar - Galicia", "Tarjetas a Pagar"),
    cuenta(3, "03.01.01.001.001", "Capital Social", "Capital"),
    cuenta(4, "04.01.01.001.001", "Ventas", "Ventas"),
    cuenta(5, "04.02.01.001.001", "Alquileres", "Gastos"),
    cuenta(6, "05.01.01.001.001", "Otra", "Otro"),
  ],
};

test("derives the tipo from the code, blank when the code is not in the standard plan", async () => {
  loggedIn();
  mockApi({ "GET /cuentacontable/listado": PLAN });
  const out = (await cuentas.run([], undefined)) as { cuentas: { tipo: string }[] };
  expect(out.cuentas.map((c) => c.tipo)).toEqual(["activo", "pasivo", "patrimonio", "ingreso", "egreso", ""]);
});

test("<busca> filters by code, name or rubro, ignoring case and accents", async () => {
  loggedIn();
  mockApi({ "GET /cuentacontable/listado": PLAN });
  const ids = async (busca: string) =>
    ((await cuentas.run([busca], undefined)) as { cuentas: { id: string }[] }).cuentas.map((c) => c.id);
  expect(await ids("CREDITO")).toEqual(["2"]);
  expect(await ids("04.")).toEqual(["4", "5"]);
  expect(await ids("gastos")).toEqual(["5"]);
  expect(await cuentas.run(["nada"], undefined)).toEqual({ cuentas: "0 cuentas matching nada" });
});

test("takes one <busca> at most", async () => {
  loggedIn();
  await expectAxiError(cuentas.run(["Caja", "Banco"], undefined), "VALIDATION_ERROR");
});

test("names itself on bad flags, takes --usuario, and a null listing is empty", async () => {
  loggedIn();
  await expectAxiError(cuentas.run(["--x"], undefined), "VALIDATION_ERROR", "for `cuentas`");
  mockApi({ "GET /cuentacontable/listado": null });
  expect(await cuentas.run(["--usuario", "ana@x.com"], undefined)).toEqual({ cuentas: "0 cuentas" });
});

test("only strips a leading code from names", async () => {
  loggedIn();
  mockApi({
    "GET /cuentacontable/listado": { items: [{ id: 1, arbol: "01.01", cuenta: "Caja 2", rubro: "Fondos 1" }] },
  });
  const out = (await cuentas.run([], undefined)) as { cuentas: Record<string, unknown>[] };
  expect(out.cuentas[0]).toMatchObject({ cuenta: "Caja 2", rubro: "Fondos 1" });
});
