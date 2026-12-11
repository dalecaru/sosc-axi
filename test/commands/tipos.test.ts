import { expect, test } from "bun:test";
import { tipos } from "../../src/commands/tipos.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

test("searches a modulo, name read from the field named after it", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /tipo/listado/condicioniva/Consumidor": {
      items: [{ id: 5, condicionIVA: "Consumidor Final", condicionmini: "CF" }],
    },
  });
  expect(await tipos.run(["condicioniva", "Consumidor"], undefined)).toEqual({
    count: "1 tipos",
    tipos: [{ id: "5", nombre: "Consumidor Final" }],
  });
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
});

test("without busca lists the whole modulo", async () => {
  loggedIn();
  mockApi({ "GET /tipo/listado/moneda/": { items: [{ id: 1, moneda: "ARS" }] } });
  expect(await tipos.run(["moneda"], undefined)).toEqual({ count: "1 tipos", tipos: [{ id: "1", nombre: "ARS" }] });
});

test("no match", async () => {
  loggedIn();
  mockApi({ "GET /tipo/listado/moneda/zzz": { items: [] } });
  expect(await tipos.run(["moneda", "zzz"], undefined)).toEqual({ tipos: "0 tipos" });
});

test("unknown modulo lists the known ones without calling the API", async () => {
  loggedIn();
  const calls = mockApi({});
  const error = await expectAxiError(tipos.run(["foo"], undefined), "VALIDATION_ERROR", "unknown modulo foo");
  const modulos =
    "modulos: bancos, condicioniibb, condicioniva, condicionventa, creditofiscal, listaprecio, moneda, monotributo, perfil, vendedor";
  expect(error.suggestions).toEqual([modulos]);
  expect(tipos.help).toContain(`\n${modulos}\n`);
  expect(calls).toHaveLength(0);
});

test("modulo is required", async () => {
  loggedIn();
  await expectAxiError(tipos.run([], undefined), "VALIDATION_ERROR", "modulo is required");
});

test("strips accents from busca; a row without the modulo field has an empty nombre", async () => {
  loggedIn();
  const calls = mockApi({ "GET /tipo/listado/creditofiscal/credito": { items: [{ id: 2, otro: "x" }] } });
  expect(await tipos.run(["creditofiscal", "crédito"], undefined)).toEqual({
    count: "1 tipos",
    tipos: [{ id: "2", nombre: "" }],
  });
  expect(calls[0]!.path).toBe("/tipo/listado/creditofiscal/credito");
});

test("an empty response body is no match", async () => {
  loggedIn();
  mockApi({ "GET /tipo/listado/moneda/": new Response("") });
  expect(await tipos.run(["moneda"], undefined)).toEqual({ tipos: "0 tipos" });
});

test("an unknown flag lists the valid ones", async () => {
  loggedIn();
  const error = await expectAxiError(
    tipos.run(["moneda", "--x"], undefined),
    "VALIDATION_ERROR",
    "unknown flag --x for `tipos`",
  );
  expect(error.suggestions).toEqual(["valid flags for `tipos`: --usuario (--help always allowed)"]);
});
