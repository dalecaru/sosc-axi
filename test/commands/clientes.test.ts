import { expect, test } from "bun:test";
import { clientes } from "../../src/commands/clientes.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] } },
  });

test("lists clientes and proveedores by default, labeling each row's tipo", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [
        { id: 7, cuit: "30500001735", clipro: " Banco de Galicia ", idcondicioniva: 1 },
        { id: 8, cuit: "20111111112", clipro: "Juan" },
      ],
    },
    "GET /cliente/listado?pagina=1&registros=500&cliente=true": { paginas: 1, items: [{ id: 8 }] },
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 1, items: [{ id: 7 }] },
  });
  const out = (await clientes.run([], undefined)) as Record<string, unknown>;
  expect(calls.map((c) => c.auth)).toEqual(["Bearer jwtc-11", "Bearer jwtc-11", "Bearer jwtc-11"]);
  expect(out.cuit).toBe("20123456789");
  expect(out.count).toBe("2 clientes, page 1 of 1");
  expect(out.clientes).toEqual([
    { id: "7", cuit: "30500001735", nombre: "Banco de Galicia", tipo: "proveedor" },
    { id: "8", cuit: "20111111112", nombre: "Juan", tipo: "cliente" },
  ]);
  expect(out.help).toBeUndefined();
});

test("labels ambos for ids in both lists, even when they sit on different pages", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [
        { id: 1, cuit: "3", clipro: "Cli" },
        { id: 2, cuit: "4", clipro: "Other" },
        { id: 3, cuit: "1", clipro: "Both" },
        { id: 4, cuit: "2", clipro: "Prov" },
      ],
    },
    "GET /cliente/listado?pagina=1&registros=500&cliente=true": { paginas: 2, items: [{ id: 1 }] },
    "GET /cliente/listado?pagina=2&registros=500&cliente=true": { paginas: 2, items: [{ id: 3 }] },
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 1, items: [{ id: 3 }, { id: 4 }] },
  });
  const out = (await clientes.run(["--pagina", "2", "--registros", "2"], undefined)) as Record<string, unknown>;
  expect(out.clientes).toEqual([
    { id: "3", cuit: "1", nombre: "Both", tipo: "ambos" },
    { id: "4", cuit: "2", nombre: "Prov", tipo: "proveedor" },
  ]);
});

test("stops paging a side list at its first empty page, whatever paginas claims", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    "GET /cliente/listado?pagina=1&registros=500&cliente=true": { paginas: 1e9, items: [{ id: 5 }] },
    "GET /cliente/listado?pagina=2&registros=500&cliente=true": { paginas: 1e9, items: [] },
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 1, items: [] },
  });
  const out = (await clientes.run([], undefined)) as Record<string, unknown>;
  expect(out.clientes).toEqual([{ id: "5", cuit: "1", nombre: "Ana", tipo: "cliente" }]);
  expect(calls).toHaveLength(4);
});

test("fails instead of guessing a tipo for a row in neither side list", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Gone" }],
    },
    "GET /cliente/listado?pagina=1&registros=500&cliente=true": { paginas: 1, items: [{ id: 6 }] },
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 1, items: [{ id: 7 }] },
  });
  const error = await expectAxiError(clientes.run([], undefined), "API_ERROR", "neither");
  expect(error.suggestions.join()).toContain("--tipo");
});

test("gives up after 50 pages of a side list instead of mislabeling rows", async () => {
  loggedIn();
  const endless = Object.fromEntries(
    Array.from({ length: 51 }, (_, i) => [
      `GET /cliente/listado?pagina=${i + 1}&registros=500&cliente=true`,
      { paginas: 1e9, items: [{ id: i }] },
    ]),
  );
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 1, items: [] },
    ...endless,
  });
  const error = await expectAxiError(clientes.run([], undefined), "API_ERROR", "more than 50 pages");
  expect(error.suggestions.join()).toContain("--tipo");
  expect(calls.filter((c) => c.path.endsWith("registros=500&cliente=true"))).toHaveLength(50);
});

test("--tipo proveedor asks only for proveedores and labels them so", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=2&registros=50&proveedor=true": {
      paginas: 3,
      items: [{ id: 9, cuit: "1", clipro: "Acme" }],
    },
  });
  const out = (await clientes.run(["--tipo", "proveedor", "--pagina", "2"], undefined)) as Record<string, unknown>;
  expect(out.clientes).toEqual([{ id: "9", cuit: "1", nombre: "Acme", tipo: "proveedor" }]);
  expect(out.count).toBe("1 proveedores, page 2 of 3");
  expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
});

test("--tipo cliente asks only for clientes", async () => {
  loggedIn();
  const calls = mockApi({ "GET /cliente/listado?pagina=1&registros=50&cliente=true": { items: [] } });
  expect(await clientes.run(["--tipo", "cliente"], undefined)).toEqual({ clientes: "0 clientes" });
  expect(calls).toHaveLength(1);
});

// The API serves 16-50 rows per page whatever registros asks: a list of `total` clientes in 50-row pages.
const pages = (total: number) => {
  const paginas = Math.ceil(total / 50);
  return Object.fromEntries(
    Array.from({ length: paginas + 1 }, (_, i) => [
      `GET /cliente/listado?pagina=${i + 1}&registros=50&cliente=true`,
      {
        paginas,
        items: Array.from({ length: Math.max(0, Math.min(50, total - i * 50)) }, (_, j) => ({ id: i * 50 + j })),
      },
    ]),
  );
};
const idsOf = (out: unknown) => ((out as { clientes: { id: string }[] }).clientes ?? []).map((c) => Number(c.id));
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

test("--registros over 50 collects 50-row API pages until it has them all", async () => {
  loggedIn();
  const calls = mockApi(pages(125));
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "200"], undefined)) as Record<string, unknown>;
  expect(idsOf(out)).toEqual(range(0, 125));
  expect(out.count).toBe("125 clientes, page 1 of 1");
  expect(out.help).toBeUndefined();
  expect(calls.map((c) => c.path)).toEqual(
    [1, 2, 3].map((p) => `/cliente/listado?pagina=${p}&registros=50&cliente=true`),
  );
});

test("a later page over 50 rows starts where the previous one ended", async () => {
  loggedIn();
  const calls = mockApi(pages(125));
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "60", "--pagina", "2"], undefined)) as Record<
    string,
    unknown
  >;
  expect(idsOf(out)).toEqual(range(60, 120));
  expect(out.count).toBe("60 clientes, page 2 of 3");
  expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
  expect(calls).toHaveLength(2);
});

test("--registros under 16 cuts its page out of a 50-row API page", async () => {
  loggedIn();
  const calls = mockApi(pages(125));
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "10", "--pagina", "2"], undefined)) as Record<
    string,
    unknown
  >;
  expect(idsOf(out)).toEqual(range(10, 20));
  expect(out.count).toBe("10 clientes, page 2 of 13");
  expect(out.help).toEqual(["Run with `--pagina 3` for more"]);
  // The last API page gives the total, for the page count.
  expect(calls.map((c) => c.path)).toEqual([1, 3].map((p) => `/cliente/listado?pagina=${p}&registros=50&cliente=true`));
});

test("a page past the end of a collected listing says so", async () => {
  loggedIn();
  mockApi({ "GET /cliente/listado?pagina=5&registros=50&cliente=true": { paginas: 3, items: [] } });
  expect(await clientes.run(["--tipo", "cliente", "--registros", "200", "--pagina", "2"], undefined)).toEqual({
    clientes: "0 clientes on page 2",
  });
});

test("an empty later page says so", async () => {
  loggedIn();
  mockApi({ "GET /cliente/listado?pagina=4&registros=50&cliente=true&proveedor=true": new Response("") });
  expect(await clientes.run(["--pagina", "4"], undefined)).toEqual({ clientes: "0 clientes on page 4" });
});

test("an empty --tipo proveedor listing says no proveedores", async () => {
  loggedIn();
  mockApi({ "GET /cliente/listado?pagina=1&registros=50&proveedor=true": { paginas: 0, items: [] } });
  expect(await clientes.run(["--tipo", "proveedor"], undefined)).toEqual({ clientes: "0 proveedores" });
});

test("an empty later --tipo proveedor page says no proveedores", async () => {
  loggedIn();
  mockApi({ "GET /cliente/listado?pagina=4&registros=50&proveedor=true": { paginas: 3, items: [] } });
  expect(await clientes.run(["--tipo", "proveedor", "--pagina", "4"], undefined)).toEqual({
    clientes: "0 proveedores on page 4",
  });
});

test("rejects a bad --tipo or --pagina before calling the API", async () => {
  loggedIn();
  const calls = mockApi({});
  await expectAxiError(clientes.run(["--tipo", "ambos"], undefined), "VALIDATION_ERROR", "--tipo must be one of");
  await expectAxiError(clientes.run(["--pagina", "0"], undefined), "VALIDATION_ERROR", "--pagina must be");
  await expectAxiError(clientes.run(["--registros", "0"], undefined), "VALIDATION_ERROR", "--registros must be");
  await expectAxiError(clientes.run(["--x"], undefined), "VALIDATION_ERROR", "unknown flag --x for `clientes`");
  expect(calls).toEqual([]);
});

const paths = (calls: { path: string }[]) => calls.map((c) => Number(c.path.match(/pagina=(\d+)/)![1]));

test("--registros 16 is served by the API as is", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=16&cliente=true": { paginas: 1, items: [{ id: 1 }] },
  });
  expect(idsOf(await clientes.run(["--tipo", "cliente", "--registros", "16"], undefined))).toEqual([1]);
  expect(calls).toHaveLength(1);
});

test("over 50 rows stops collecting once it has the page, then jumps to the last page for the count", async () => {
  loggedIn();
  const calls = mockApi(pages(200));
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "100"], undefined)) as Record<string, unknown>;
  expect(idsOf(out)).toEqual(range(0, 100));
  expect(out.count).toBe("100 clientes, page 1 of 2");
  expect(paths(calls)).toEqual([1, 2, 4]);
});

test("a full last page ends the collection", async () => {
  loggedIn();
  const calls = mockApi(pages(50));
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "100"], undefined)) as Record<string, unknown>;
  expect(out.count).toBe("50 clientes, page 1 of 1");
  expect(paths(calls)).toEqual([1]);
});

test("a short page ends the collection whatever paginas claims", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": {
      paginas: 3,
      items: range(0, 30).map((id) => ({ id })),
    },
  });
  const out = (await clientes.run(["--tipo", "cliente", "--registros", "100"], undefined)) as Record<string, unknown>;
  expect(out.count).toBe("30 clientes, page 1 of 1");
  expect(paths(calls)).toEqual([1]);
});

test("a side list with an empty body or no items array ends there", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    "GET /cliente/listado?pagina=1&registros=500&cliente=true": new Response(""),
    "GET /cliente/listado?pagina=1&registros=500&proveedor=true": { paginas: 2, items: {} },
  });
  await expectAxiError(clientes.run([], undefined), "API_ERROR", "Row 5 is in neither");
});
