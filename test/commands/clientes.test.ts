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
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: 1, items: [{ id: 8 }] },
  });
  const out = (await clientes.run([], undefined)) as Record<string, unknown>;
  expect(calls.map((c) => c.auth)).toEqual(["Bearer jwtc-11", "Bearer jwtc-11"]);
  expect(out.cuit).toBe("20123456789");
  expect(out.count).toBe("2 clientes, page 1 of 1");
  expect(out.clientes).toEqual([
    { id: "7", cuit: "30500001735", nombre: "Banco de Galicia", tipo: "proveedor" },
    { id: "8", cuit: "20111111112", nombre: "Juan", tipo: "cliente" },
  ]);
  expect(out.help).toBeUndefined();
});

test("--buscar filters the requested page and the cliente membership scan", async () => {
  loggedIn();
  const search = "&txbuscar=Jos%C3%A9%20%26%20Hijos";
  mockApi({
    [`GET /cliente/listado?pagina=2&registros=16&cliente=true&proveedor=true${search}`]: {
      paginas: 3,
      items: [
        { id: 9, clipro: "José & Hijos" },
        { id: 10, clipro: "José & Hijos SRL" },
      ],
    },
    [`GET /cliente/listado?pagina=1&registros=50&cliente=true${search}`]: {
      paginas: 2,
      items: [{ id: 8 }],
    },
    [`GET /cliente/listado?pagina=2&registros=50&cliente=true${search}`]: {
      paginas: 2,
      items: [{ id: 9 }],
    },
  });
  expect(await clientes.run(["--buscar", "José & Hijos", "--pagina", "2", "--registros", "16"], undefined)).toEqual({
    cuit: "20123456789",
    count: "2 clientes, page 2 of 3",
    clientes: [
      { id: "9", cuit: "", nombre: "José & Hijos", tipo: "cliente" },
      { id: "10", cuit: "", nombre: "José & Hijos SRL", tipo: "proveedor" },
    ],
    help: ["Run with `--pagina 3` for more"],
  });
});

test("labels overlapping ids as cliente even when they sit on different pages", async () => {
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
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: 2, items: [{ id: 1 }] },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true": { paginas: 2, items: [{ id: 3 }] },
  });
  const out = (await clientes.run(["--pagina", "2", "--registros", "2"], undefined)) as Record<string, unknown>;
  expect(out.clientes).toEqual([
    { id: "3", cuit: "1", nombre: "Both", tipo: "cliente" },
    { id: "4", cuit: "2", nombre: "Prov", tipo: "proveedor" },
  ]);
});

test("stops paging the cliente list at its first empty page, whatever paginas claims", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: 1e9, items: [{ id: 5 }] },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true": { paginas: 1e9, items: [] },
  });
  const out = (await clientes.run([], undefined)) as Record<string, unknown>;
  expect(out.clientes).toEqual([{ id: "5", cuit: "1", nombre: "Ana", tipo: "cliente" }]);
  expect(calls).toHaveLength(3);
});

test.each([1e9, null])("a reported overflow skips page 51 (last count: %s)", async (lastCount) => {
  loggedIn();
  const endless = Object.fromEntries(
    Array.from({ length: 51 }, (_, i) => [
      `GET /cliente/listado?pagina=${i + 1}&registros=50&cliente=true`,
      { paginas: i === 49 ? lastCount : 1e9, items: [{ id: i }] },
    ]),
  );
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    ...endless,
  });
  const error = await expectAxiError(clientes.run([], undefined), "API_ERROR", "more than 50 pages (2,500 rows)");
  expect(error.suggestions.join()).toContain("--tipo cliente");
  expect(error.suggestions.join()).toContain("--tipo proveedor");
  expect(calls.filter((c) => c.path.endsWith("registros=50&cliente=true"))).toHaveLength(50);
});

test.each([2500, 2501])("the default listing probes for overflow with %d clientes and no page count", async (total) => {
  loggedIn();
  const calls = mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: Math.ceil(total / 50),
      items: [{ id: 2499 }],
    },
    ...Object.fromEntries(Object.entries(pages(total)).map(([path, page]) => [path, { items: page.items }])),
  });
  const result = clientes.run([], undefined);
  if (total === 2500) {
    expect(await result).toMatchObject({ clientes: [{ id: "2499", tipo: "cliente" }] });
  } else {
    await expectAxiError(result, "API_ERROR", "more than 50 pages (2,500 rows)");
  }
  expect(calls.filter((c) => c.path.endsWith("registros=50&cliente=true"))).toHaveLength(51);
});

test("--tipo proveedor excludes clientes before paginating and counts only proveedor-only rows", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 2,
      items: [{ id: 1 }, { id: 51 }, { id: 52 }, ...range(2, 49).map((id) => ({ id }))],
    },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true&proveedor=true": {
      paginas: 2,
      items: [{ id: 0 }, { id: 49 }, { id: 53, cuit: "1", clipro: "Acme" }, { id: 50 }, { id: 54 }, { id: 55 }],
    },
    ...pages(51),
  });
  const args = ["--tipo", "proveedor", "--registros", "2"];
  const first = (await clientes.run(args, undefined)) as Record<string, unknown>;
  expect(idsOf(first)).toEqual([51, 52]);
  expect(first.count).toBe("2 proveedores, page 1 of 3");
  expect(first.help).toEqual(["Run with `--pagina 2` for more"]);

  const second = (await clientes.run([...args, "--pagina", "2"], undefined)) as Record<string, unknown>;
  expect(idsOf(second)).toEqual([53, 54]);
  expect((second.clientes as unknown[])[0]).toEqual({ id: "53", cuit: "1", nombre: "Acme", tipo: "proveedor" });
  expect(second.count).toBe("2 proveedores, page 2 of 3");
  expect(second.help).toEqual(["Run with `--pagina 3` for more"]);

  const last = (await clientes.run([...args, "--pagina", "3"], undefined)) as Record<string, unknown>;
  expect(idsOf(last)).toEqual([55]);
  expect(last.count).toBe("1 proveedores, page 3 of 3");
  expect(last.help).toBeUndefined();
  expect(await clientes.run([...args, "--pagina", "4"], undefined)).toEqual({ clientes: "0 proveedores on page 4" });
});

test("--buscar with --tipo proveedor pages only matching proveedor-only rows", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true&txbuscar=Acme": {
      paginas: 2,
      items: [{ id: 1 }, { id: 2 }],
    },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true&proveedor=true&txbuscar=Acme": {
      paginas: 2,
      items: [{ id: 3 }],
    },
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&txbuscar=Acme": { paginas: 1, items: [{ id: 1 }] },
  });
  const args = ["--buscar", "Acme", "--tipo", "proveedor", "--registros", "1", "--pagina", "2"];
  const out = (await clientes.run(args, undefined)) as Record<string, unknown>;
  expect(idsOf(out)).toEqual([3]);
  expect(out.count).toBe("1 proveedores, page 2 of 2");
});

test("--tipo proveedor uses cliente membership beyond 50 pages", async () => {
  loggedIn();
  mockApi({
    ...pages(2501),
    ...Object.fromEntries(Object.entries(pages(2502)).map(([path, page]) => [`${path}&proveedor=true`, page])),
  });
  const out = (await clientes.run(["--tipo", "proveedor"], undefined)) as Record<string, unknown>;
  expect(idsOf(out)).toEqual([2501]);
  expect(out.count).toBe("1 proveedores, page 1 of 1");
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
  mockApi({ "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": { paginas: 0, items: [] } });
  expect(await clientes.run(["--tipo", "proveedor"], undefined)).toEqual({ clientes: "0 proveedores" });
});

test("--tipo proveedor says no proveedores when every row is also in the cliente list", async () => {
  loggedIn();
  const response = { paginas: 1, items: [{ id: 1 }, { id: 2 }] };
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": response,
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": response,
  });
  expect(await clientes.run(["--tipo", "proveedor"], undefined)).toEqual({ clientes: "0 proveedores" });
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

test("labels mixed rows proveedor when the cliente list is empty", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 5, cuit: "1", clipro: "Ana" }],
    },
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { items: [] },
  });
  const expected = [{ id: "5", cuit: "1", nombre: "Ana", tipo: "proveedor" }];
  expect(await clientes.run([], undefined)).toMatchObject({ clientes: expected });
  expect(await clientes.run(["--tipo", "proveedor"], undefined)).toMatchObject({ clientes: expected });
});

test.each(["default", "proveedor"])("%s listing rejects malformed cliente membership pages", async (tipo) => {
  loggedIn();
  const args = tipo === "default" ? [] : ["--tipo", tipo];
  const combined = {
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: 1,
      items: [{ id: 1 }, { id: 2 }],
    },
  };
  mockApi({ ...combined, "GET /cliente/listado?pagina=1&registros=50&cliente=true": new Response("") });
  await expectAxiError(clientes.run(args, undefined), "API_ERROR", "Invalid cliente list on page 1");

  mockApi({
    ...combined,
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: 2, items: [{ id: 1 }] },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true": { paginas: 2, items: { id: 2 } },
  });
  await expectAxiError(clientes.run(args, undefined), "API_ERROR", "Invalid cliente list on page 2");

  for (const paginas of ["unknown", true, 1.5]) {
    mockApi({
      ...combined,
      "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas, items: [{ id: 1 }] },
    });
    await expectAxiError(
      clientes.run(args, undefined),
      "API_ERROR",
      /Invalid cliente list on page 1: expected paginas/,
    );
  }
});

test("role classification keeps scanning when paginas is null or missing", async () => {
  loggedIn();
  mockApi({
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: null, items: [{ id: 1 }] },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true": { items: [{ id: 2 }] },
    "GET /cliente/listado?pagina=3&registros=50&cliente=true": { paginas: 3, items: [{ id: 5 }] },
    "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true": {
      paginas: null,
      items: [{ id: 2 }, { id: 3 }],
    },
    "GET /cliente/listado?pagina=2&registros=50&cliente=true&proveedor=true": {
      items: [{ id: 1 }, { id: 4 }, { id: 5 }],
    },
    "GET /cliente/listado?pagina=3&registros=50&cliente=true&proveedor=true": { items: [] },
  });
  expect(await clientes.run([], undefined)).toMatchObject({
    clientes: [
      { id: "2", tipo: "cliente" },
      { id: "3", tipo: "proveedor" },
    ],
  });
  const out = (await clientes.run(["--tipo", "proveedor", "--registros", "1", "--pagina", "2"], undefined)) as Record<
    string,
    unknown
  >;
  expect(idsOf(out)).toEqual([4]);
  expect(out.count).toBe("1 proveedores, page 2 of 2");
  expect(out.help).toBeUndefined();
});

test("--tipo proveedor rejects malformed combined pages instead of returning a partial count", async () => {
  loggedIn();
  const args = ["--tipo", "proveedor"];
  const firstPage = "GET /cliente/listado?pagina=1&registros=50&cliente=true&proveedor=true";
  const secondPage = "GET /cliente/listado?pagina=2&registros=50&cliente=true&proveedor=true";
  const firstRows = [{ id: 1 }, { id: 2 }];
  mockApi({ [firstPage]: { paginas: "unknown", items: firstRows } });
  await expectAxiError(clientes.run(args, undefined), "API_ERROR", /Invalid combined list on page 1: expected paginas/);

  const first = {
    [firstPage]: { paginas: "2", items: firstRows },
    "GET /cliente/listado?pagina=1&registros=50&cliente=true": { paginas: 1, items: [{ id: 1 }] },
  };
  mockApi({ ...first, [secondPage]: new Response("") });
  await expectAxiError(
    clientes.run(args, undefined),
    "API_ERROR",
    /Invalid combined list on page 2: expected an items array/,
  );

  mockApi({ ...first, [secondPage]: { paginas: 1, items: [{ id: 3 }] } });
  await expectAxiError(clientes.run(args, undefined), "API_ERROR", /Invalid combined list on page 2: expected paginas/);

  mockApi({ ...first, [secondPage]: { items: [] } });
  const out = (await clientes.run(args, undefined)) as Record<string, unknown>;
  expect(idsOf(out)).toEqual([2]);
  expect(out.count).toBe("1 proveedores, page 1 of 1");
});
