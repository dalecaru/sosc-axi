import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ventas } from "../../src/commands/ventas.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: {
      "ana@x.com": { jwt: "u", cuit: "11", cuits: [{ id: "11", cuit: "20123456789", jwtc: "jwtc-11" }] },
      "bob@x.com": { jwt: "b", cuit: "22", cuits: [{ id: "22", cuit: "20987654321", jwtc: "jwtc-22" }] },
    },
  });

test("defaults to facturas of the month, all CAE states, naming the cliente", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /venta/listado/facturas/mes/todas?pagina=1&registros=50&anuladas=1": {
      items: [{ id: 1, clipro: { clipro: "CF" } }],
    },
  });
  const out = (await ventas.run([], undefined)) as { ventas: Record<string, unknown>[] };
  expect(calls[0]!.auth).toBe("Bearer jwtc-11");
  expect(out.ventas[0]!.cliente).toBe("CF");
});

test("--modo and --cae go in the path", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /venta/listado/notascredito/mes_anterior/sincae?pagina=1&registros=50&anuladas=1": { items: [] },
  });
  expect(
    await ventas.run(["--modo", "notascredito", "--cae", "sincae", "--periodo", "mes_anterior"], undefined),
  ).toEqual({ ventas: "0 ventas in mes_anterior" });
  expect(calls).toHaveLength(1);
});

test("accepts every --modo and --cae", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /venta/listado/borradores/mes/concae?pagina=1&registros=50&anuladas=1": { items: [] },
    "GET /venta/listado/facturas/mes/todas?pagina=1&registros=50&anuladas=1": { items: [] },
    "GET /venta/listado/todas/mes/todas?pagina=1&registros=50&anuladas=1": { items: [] },
  });
  await ventas.run(["--modo", "borradores", "--cae", "concae"], undefined);
  await ventas.run(["--modo", "facturas", "--cae", "todas"], undefined);
  await ventas.run(["--modo", "todas"], undefined);
  expect(calls.map((c) => c.path)).toEqual([
    "/venta/listado/borradores/mes/concae?pagina=1&registros=50&anuladas=1",
    "/venta/listado/facturas/mes/todas?pagina=1&registros=50&anuladas=1",
    "/venta/listado/todas/mes/todas?pagina=1&registros=50&anuladas=1",
  ]);
});

test("filters search /venta/consulta and reject --cae", async () => {
  loggedIn();
  const calls = mockApi({ "POST /venta/consulta?pagina=1&registros=50": { items: [] } });
  await ventas.run(["--tipo", "C", "--desde", "2026-01-01", "--hasta", "2026-01-31"], undefined);
  expect(calls[0]!.body).toMatchObject({ tipo_factura: ["C"] });
  await expectAxiError(ventas.run(["--tipo", "F", "--cae", "sincae"], undefined), "VALIDATION_ERROR", "--cae can't");
});

test("invalid --modo / --cae are validation errors", async () => {
  loggedIn();
  mockApi({});
  await expectAxiError(ventas.run(["--modo", "x"], undefined), "VALIDATION_ERROR", "--modo must be one of");
  await expectAxiError(ventas.run(["--cae", "x"], undefined), "VALIDATION_ERROR", "--cae must be one of");
});

test("requires an active CUIT", async () => {
  seed({ default: "ana@x.com", accounts: { "ana@x.com": { jwt: "u", cuits: [] } } });
  await expectAxiError(ventas.run([], undefined), "VALIDATION_ERROR", "No active CUIT");
});

test("view <id> shows one venta", async () => {
  loggedIn();
  mockApi({ "GET /venta/detalle/933742304": { cabecera: { clipro: "X" } } });
  const out = (await ventas.run(["view", "933742304"], undefined)) as Record<string, unknown>;
  expect(out.cliente).toBe("X");
  await expectAxiError(ventas.run(["view", "x"], undefined), "VALIDATION_ERROR", "numeric ventas id is required");
});

test("wraps the venta module", () => {
  expect(ventas.module).toBe("Ventas");
});

test.each(["create", "update", "delete", "archive", "cae", "pdf", "email"])(
  "%s names itself in flag errors",
  async (sub) => {
    mockApi({});
    const args = sub === "create" ? [sub] : [sub, "5"];
    await expectAxiError(ventas.run([...args, "--x"], undefined), "VALIDATION_ERROR", `--x for \`ventas ${sub}\``);
  },
);

describe("create", () => {
  const VENTA = {
    fecha: "2026-10-22",
    cuitclipro: "50000000016",
    fcncnd: "F",
    letra: "C",
    puntoventa: 1,
    productos: [{ id: 772500, u: 7, fc: 1, fu: 1550, fa: 21 }],
  };
  const file = (body: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), "venta-")), "venta.json");
    writeFileSync(path, JSON.stringify(body));
    return path;
  };
  const create = (args: string[]) => ventas.run(["create", ...args], undefined) as Promise<Record<string, unknown>>;

  test("PUTs the venta with a fresh uniqueid and without asking AFIP for a CAE", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /venta": { id: 933742304 } });
    const out = await create(["--file", file(VENTA)]);
    const body = calls[0]!.body as Record<string, unknown>;
    expect(calls[0]!.path).toBe("/venta");
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
    expect(body).toMatchObject({ ...VENTA, obtienecae: false });
    expect(body.uniqueid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(out).toMatchObject({ venta: "created 933742304 without CAE", id: "933742304", uniqueid: body.uniqueid });
    expect(out.help).toEqual([
      "Run `sosc-axi ventas cae 933742304` to check the CAE",
      "Run `sosc-axi ventas pdf 933742304` to download the PDF",
      "Run `sosc-axi ventas email 933742304` to email it to the cliente",
    ]);
    await create(["--file", file(VENTA)]);
    expect((calls[1]!.body as Record<string, unknown>).uniqueid).not.toBe(body.uniqueid);
  });

  test.each([
    [{ ok: true }],
    [{ id: { n: 5 } }],
    [{ idventa: "abc" }],
    [{ id: "", idventa: null, idcomprobante: "x" }],
    [null],
  ])("a response %j without a numeric id may or may not have created the venta", async (res) => {
    loggedIn();
    mockApi({ "PUT /venta": res });
    const e = await expectAxiError(
      create(["--file", file({ ...VENTA, uniqueid: "u-3" })]),
      "API_ERROR",
      "answered without a venta id: the venta may or may not have been created",
    );
    expect(e.suggestions).toContain("Run `sosc-axi ventas --periodo hoy` to check");
    expect(e.suggestions.join()).toContain('"uniqueid": "u-3"');
  });

  test("reads the id from the first numeric alias", async () => {
    loggedIn();
    mockApi({ "PUT /venta": { id: "", idventa: "77" } });
    const out = await create(["--file", file(VENTA)]);
    expect(out).toMatchObject({ venta: "created 77 without CAE", id: "77" });
    mockApi({ "PUT /venta": { idcomprobante: 78 } });
    expect((await create(["--file", file(VENTA)])).id).toBe("78");
  });

  test("--cae asks AFIP for a CAE and keeps a given uniqueid", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /venta": { id: 5, cae: "75123456789012" } });
    const out = await create(["--file", file({ ...VENTA, uniqueid: "u-1", obtienecae: false }), "--cae"]);
    expect(calls[0]!.body).toMatchObject({ obtienecae: true, uniqueid: "u-1" });
    expect(out).toMatchObject({ venta: "created 5, CAE requested" });
    expect(JSON.stringify(out)).not.toContain("75123456789012");
    expect(out.help).toContain("Run `sosc-axi ventas cae 5` to check the CAE");
  });

  test("hints keep an explicit --usuario on the account it created in", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /venta": { id: 5 } });
    const out = await create(["--file", file(VENTA), "--cae", "--usuario", "bob@x.com"]);
    expect(calls[0]!.auth).toBe("Bearer jwtc-22");
    expect(out.help).toEqual([
      "Run `sosc-axi ventas cae 5 --usuario bob@x.com` to check the CAE",
      "Run `sosc-axi ventas pdf 5 --usuario bob@x.com` to download the PDF",
      "Run `sosc-axi ventas email 5 --usuario bob@x.com` to email it to the cliente",
    ]);
  });

  test("--dry-run validates and shows the request without calling the API", async () => {
    const calls = mockApi({});
    const out = await create(["--file", file(VENTA), "--dry-run", "--cae"]);
    expect(calls).toEqual([]);
    expect(out.request).toBe("PUT /venta (dry run, nothing sent)");
    expect(out.body).toMatchObject({ ...VENTA, obtienecae: true });
  });

  test("failures hint at retrying with the same uniqueid", async () => {
    loggedIn();
    mockApi({ "PUT /venta": { error: "Error: AFIP no responde" } });
    const e = await expectAxiError(
      create(["--file", file({ ...VENTA, uniqueid: "u-2" })]),
      "API_ERROR",
      "AFIP no responde",
    );
    expect(e.suggestions.join()).toContain('"uniqueid": "u-2"');
  });

  test("--file is required and must hold a JSON object", async () => {
    mockApi({});
    const e = await expectAxiError(create([]), "VALIDATION_ERROR", "--file is required");
    expect(e.suggestions).toEqual(["sosc-axi ventas create --file venta.json --dry-run"]);
    await expectAxiError(create(["--file", "/nonexistent/venta.json"]), "VALIDATION_ERROR", "cannot read");
    const bad = join(mkdtempSync(join(tmpdir(), "venta-")), "bad.json");
    writeFileSync(bad, "{nope");
    await expectAxiError(create(["--file", bad]), "VALIDATION_ERROR", "not valid JSON");
    await expectAxiError(create(["--file", file([VENTA])]), "VALIDATION_ERROR", "a JSON object (one venta)");
  });

  test.each([
    [{ fcncnd: "X" }, "fcncnd must be one of F, C, D"],
    [{ letra: "X" }, "letra must be one of A, B, C, E, M, T, Z, O"],
    [{ puntoventa: 0 }, "puntoventa must be a positive integer"],
    [{ cuitclipro: "20123456789" }, "cuitclipro 20123456789 is not a valid CUIT"],
    [{ cuitclipro: undefined }, "idclipro or cuitclipro is required"],
    [{ cuitclipro: ["50000000016"] }, "is not a valid CUIT"],
    [{ cuitclipro: undefined, idclipro: {} }, "idclipro must be a numeric id"],
    [{ idclipro: "abc" }, "idclipro must be a numeric id"],
    [{ idclipro: "7a" }, "idclipro must be a numeric id"],
    [{ idclipro: "a7" }, "idclipro must be a numeric id"],
    [{ fecha: "22/10/2026" }, "fecha must be AAAA-MM-DD"],
    [{ descuento: -1 }, "descuento must be a number >= 0"],
    [{ productos: [] }, "at least one producto or imputacion is required"],
    [{ productos: [{ fc: 0, fu: -5, fa: 22 }] }, "productos[0].fc must be a positive number"],
    [{ productos: [{ fc: 1, fu: -5 }] }, "productos[0].fu must be a positive number"],
    [{ productos: [{ fc: 1, fu: 1, fa: 22 }] }, "productos[0].fa must be one of 0, 2.5, 5, 10.5, 21, 27"],
    [{ productos: undefined, imputaciones: [{ i: "neto", v: 1550 }] }, "imputaciones[0].imputa must be an object"],
    [{ productos: { fc: -1, fu: -1 } }, "productos must be an array"],
    [{ productos: [null] }, "productos[0] must be an object"],
    [{ imputaciones: "neto" }, /: imputaciones must be an array$/],
    [{ productos: undefined, imputaciones: [null] }, "imputaciones[0] must be an object"],
    [{ productos: null }, "productos must be an array"],
    [{ imputaciones: null }, "imputaciones must be an array"],
    [{ uniqueid: { a: 1 } }, "uniqueid must be a non-empty string"],
    [{ uniqueid: " " }, "uniqueid must be a non-empty string"],
    [{ uniqueid: " u-1 " }, "uniqueid must be a non-empty string without surrounding spaces"],
    [{ cuitclipro: " 50000000016 " }, "is not a valid CUIT"],
    [{ idclipro: " 77 " }, "idclipro must be a numeric id"],
  ])("rejects %j before calling the API", async (patch, message: string | RegExp) => {
    const calls = mockApi({});
    await expectAxiError(create(["--file", file({ ...VENTA, ...patch }), "--dry-run"]), "VALIDATION_ERROR", message);
    expect(calls).toEqual([]);
  });

  test.each([
    [{ i: "neto", a: "21", v: 1000 }, "a must be one of 0, 2.5, 5, 10.5, 21, 27"],
    [{ i: "neto", a: 21, v: "1000" }, "v must be a positive number"],
  ])("rejects numeric strings in VentaLineaImputacion: %j", async (line, message) => {
    loggedIn();
    const calls = mockApi({ "PUT /venta": { id: 5 }, "PUT /venta/5": { id: 5 } });
    const body = { ...VENTA, productos: undefined };
    await expectAxiError(
      create(["--file", file({ ...body, imputaciones: [{ imputa: [line] }] })]),
      "VALIDATION_ERROR",
      `imputaciones[0].imputa[0].${message}`,
    );
    await expectAxiError(
      ventas.run(["update", "5", "--file", file({ ...body, imputaciones: [{ imputa: line }] })], undefined),
      "VALIDATION_ERROR",
      `imputaciones[0].imputa.${message}`,
    );
    expect(calls).toEqual([]);
  });

  test("rejects amounts that overflow to Infinity in the JSON", async () => {
    const calls = mockApi({});
    const path = file(null);
    writeFileSync(
      path,
      JSON.stringify({
        ...VENTA,
        numero: 0,
        descuento: 0,
        productos: [{ fc: 1, fu: 1 }],
        imputaciones: [{ imputa: [{ i: "neto", v: 1 }] }],
      })
        .replace('"numero":0', '"numero":-1e400')
        .replace('"descuento":0', '"descuento":1e400')
        .replace('"fu":1', '"fu":1e400')
        .replace('"v":1', '"v":1e400'),
    );
    await expectAxiError(
      create(["--file", path, "--dry-run"]),
      "VALIDATION_ERROR",
      "descuento must be a number >= 0; productos[0].fu must be a positive number; imputaciones[0].imputa[0].v must be a positive number; numbers out of range: productos[0].fu, numero, descuento, imputaciones[0].imputa[0].v",
    );
    expect(calls).toEqual([]);
  });

  test("accepts a CUIT whose mod 11 verifier 10 maps to check digit 9", async () => {
    mockApi({});
    const out = await create(["--file", file({ ...VENTA, cuitclipro: "30658686149" }), "--dry-run"]);
    expect(out.body).toMatchObject({ cuitclipro: "30658686149" });
    await expectAxiError(
      create(["--file", file({ ...VENTA, cuitclipro: "30658686140" }), "--dry-run"]),
      "VALIDATION_ERROR",
      "not a valid CUIT",
    );
  });

  test("lists every problem at once", async () => {
    mockApi({});
    await expectAxiError(
      create(["--file", file({ ...VENTA, letra: "X", puntoventa: -1 }), "--dry-run"]),
      "VALIDATION_ERROR",
      "letra must be one of A, B, C, E, M, T, Z, O; puntoventa must be a positive integer",
    );
  });

  test.each(["A", "T", "Z", "O"])("accepts the VentaPut resumida example with letra %s", async (letra) => {
    const body = {
      fecha: "2026-10-08",
      idclipro: 71,
      puntoventa: 1,
      numero: 0,
      letra,
      fcncnd: "F",
      imputaciones: [{ cuid: 420, imputa: [{ i: "neto", a: 21, v: 1000 }] }],
    };
    const out = await create(["--file", file(body), "--dry-run"]);
    expect(out.body).toMatchObject(body);
  });

  test.each([[{ descuento: 0 }], [{ descuento: null }], [{ fecha: null }]])("accepts %j", async (patch) => {
    const out = await create(["--file", file({ ...VENTA, ...patch }), "--dry-run"]);
    expect(out.body).toMatchObject(patch);
  });
});

describe("cae", () => {
  const status = (res: unknown, extra: Record<string, unknown> = {}) => {
    loggedIn();
    return mockApi({ "GET /cae/status/5": res, ...extra });
  };
  const run = () => ventas.run(["cae", "5"], undefined);

  test("authorized: CAE plus vencimiento from /venta/detalle", async () => {
    const calls = status(
      { obtenido: true, cae: "75123456789012", cae_obtener: null, cae_error: null },
      { "GET /venta/detalle/5": { cabecera: { caevencimiento: "2026-11-01T03:00:00.000Z" } } },
    );
    expect(await run()).toEqual({ id: "5", status: "authorized", cae: "75123456789012", vencimiento: "2026-11-01" });
    expect(calls.map((c) => c.auth)).toEqual(["Bearer jwtc-11", "Bearer jwtc-11"]);
  });

  test("authorized with a null vencimiento in the detalle says it is unavailable", async () => {
    status(
      { obtenido: true, cae: "75123456789012", cae_obtener: null, cae_error: null },
      { "GET /venta/detalle/5": { cabecera: { caevencimiento: null } } },
    );
    expect(await run()).toEqual({ id: "5", status: "authorized", cae: "75123456789012", vencimiento: "unavailable" });
  });

  test("pending while cae_obtener is set, keeping an explicit --usuario", async () => {
    const calls = status({ obtenido: false, cae: "", cae_obtener: 1, cae_error: null });
    expect(await run()).toMatchObject({ id: "5", status: "pending" });
    expect(await ventas.run(["cae", "5", "--usuario", "bob@x.com"], undefined)).toEqual({
      id: "5",
      status: "pending",
      help: ["Run `sosc-axi ventas cae 5 --usuario bob@x.com` again in a moment"],
    });
    expect(calls[1]!.auth).toBe("Bearer jwtc-22");
  });

  test("rejected shows cae_error", async () => {
    status({ obtenido: false, cae: "", cae_obtener: null, cae_error: "10016: fecha fuera de rango" });
    expect(await run()).toEqual({ id: "5", status: "rejected", error: "10016: fecha fuera de rango" });
  });

  test("not requested", async () => {
    status({ obtenido: false, cae: "", cae_obtener: null, cae_error: null });
    expect(await run()).toEqual({ id: "5", status: "not requested" });
  });

  test("a response that is not a CaeGet record is an API error", async () => {
    for (const res of [null, [{ obtenido: true, cae: "75123456789012" }], {}]) {
      status(res);
      await expectAxiError(run(), "API_ERROR", "returned no CAE status for venta 5");
    }
  });

  test("a numeric cae is not a CaeGet string CAE", async () => {
    status({ obtenido: true, cae: 75123456789012, cae_obtener: null, cae_error: null });
    expect(await run()).toEqual({ id: "5", status: "not requested" });
  });

  test("requires a numeric id", async () => {
    await expectAxiError(ventas.run(["cae"], undefined), "VALIDATION_ERROR", "numeric ventas id is required");
    await expectAxiError(ventas.run(["cae", "x"], undefined), "VALIDATION_ERROR", "numeric ventas id is required");
  });
});

describe("pdf", () => {
  const PDF = Buffer.from("%PDF-1.4\n\xff\x00binary");

  test("saves <id>.pdf in the current directory by default", async () => {
    loggedIn();
    const dir = mkdtempSync(join(tmpdir(), "pdf-"));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      mockApi({ "GET /venta/pdf/5": new Response(PDF) });
      const out = (await ventas.run(["pdf", "5"], undefined)) as Record<string, unknown>;
      const path = join(realpathSync(dir), "5.pdf");
      expect(out).toEqual({ pdf: `venta 5 saved to ${path}`, bytes: PDF.length });
      expect(readFileSync(path)).toEqual(PDF);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      process.chdir(cwd);
    }
  });

  test("--output picks the file, - writes to stdout", async () => {
    loggedIn();
    mockApi({ "GET /venta/pdf/5": () => new Response(PDF) });
    const path = join(mkdtempSync(join(tmpdir(), "pdf-")), "f.pdf");
    writeFileSync(path, "old", { mode: 0o644 });
    await ventas.run(["pdf", "5", "--output", path], undefined);
    expect(readFileSync(path)).toEqual(PDF);
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const stdout = spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await ventas.run(["pdf", "5", "--output", "-"], undefined)).toBe("");
    expect(stdout.mock.calls[0]![0]).toEqual(PDF);
  });

  test("a non-PDF response is an API_ERROR and writes nothing", async () => {
    loggedIn();
    mockApi({ "GET /venta/pdf/5": { ok: true }, "GET /venta/pdf/6": new Response("<html>") });
    const path = join(mkdtempSync(join(tmpdir(), "pdf-")), "f.pdf");
    const e = await expectAxiError(
      ventas.run(["pdf", "5", "--output", path], undefined),
      "API_ERROR",
      "no PDF for venta 5",
    );
    expect(e.suggestions).toEqual(["Run `sosc-axi ventas view 5` to check the venta exists"]);
    await expectAxiError(ventas.run(["pdf", "6", "--output", path], undefined), "API_ERROR", "no PDF for venta 6");
    expect(existsSync(path)).toBe(false);
  });

  test("requires a numeric id", async () => {
    await expectAxiError(ventas.run(["pdf"], undefined), "VALIDATION_ERROR", "numeric ventas id is required");
  });
});

test.each(["constructor", "toString", "__proto__"])("%s is not a subcommand", async (name) => {
  loggedIn();
  mockApi({});
  await expectAxiError(ventas.run([name], undefined), "VALIDATION_ERROR");
});

describe("email", () => {
  test("sends to the cliente of the ventas, at the email on file", async () => {
    loggedIn();
    const calls = mockApi({
      "GET /venta/detalle/5": { cabecera: { idclipro: 77 } },
      "GET /venta/detalle/6": { cabecera: { idclipro: "77" } },
      "POST /email/enviar": { encolado: true },
    });
    expect(await ventas.run(["email", "5", "6"], undefined)).toEqual({
      email: "queued ventas 5, 6 to the email on file of cliente 77",
    });
    expect(calls[0]!.auth).toBe("Bearer jwtc-11");
    expect(calls[2]).toMatchObject({ auth: "Bearer jwtc-11", body: { comprobantes: [5, 6], idcliente: 77 } });
  });

  test("fails unless encolado is true", async () => {
    loggedIn();
    mockApi({ "POST /email/enviar": { encolado: false } });
    await expectAxiError(ventas.run(["email", "5", "--cliente", "77"], undefined), "API_ERROR", "did not queue");
  });

  test("--email and --cliente skip the lookup", async () => {
    loggedIn();
    const calls = mockApi({ "POST /email/enviar": { encolado: true } });
    expect(await ventas.run(["email", "5", "--cliente", "77", "--email", "ana@example.com"], undefined)).toEqual({
      email: "queued venta 5 to ana@example.com",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ comprobantes: [5], idcliente: 77, email: "ana@example.com" });
  });

  test("refuses ventas of different clientes or without one", async () => {
    loggedIn();
    mockApi({
      "GET /venta/detalle/5": { cabecera: { idclipro: 77 } },
      "GET /venta/detalle/6": { cabecera: { idclipro: 78 } },
      "GET /venta/detalle/7": { cabecera: {} },
      "GET /venta/detalle/8": { cabecera: { idclipro: { id: 77 } } },
      "GET /venta/detalle/9": {},
      "GET /venta/detalle/10": new Response("null"),
      "GET /venta/detalle/11": { cabecera: { idclipro: "7a" } },
      "GET /venta/detalle/12": { cabecera: { idclipro: "a7" } },
    });
    for (const id of ["9", "10", "11", "12"]) {
      await expectAxiError(ventas.run(["email", id], undefined), "VALIDATION_ERROR", `no cliente for venta ${id}`);
    }
    await expectAxiError(ventas.run(["email", "5", "6"], undefined), "VALIDATION_ERROR", "different clientes");
    const e = await expectAxiError(ventas.run(["email", "7"], undefined), "VALIDATION_ERROR", "no cliente");
    expect(e.suggestions.join()).toContain("--cliente");
    await expectAxiError(ventas.run(["email", "8"], undefined), "VALIDATION_ERROR", "no cliente for venta 8");
  });

  test("validates ids, --cliente and --email", async () => {
    mockApi({});
    await expectAxiError(ventas.run(["email"], undefined), "VALIDATION_ERROR", "numeric ventas id is required");
    await expectAxiError(ventas.run(["email", "5", "x"], undefined), "VALIDATION_ERROR", "numeric ventas id");
    await expectAxiError(ventas.run(["email", "5", "--cliente", "x"], undefined), "VALIDATION_ERROR", "--cliente");
    for (const cliente of ["7x", "x7"]) {
      await expectAxiError(
        ventas.run(["email", "5", "--cliente", cliente], undefined),
        "VALIDATION_ERROR",
        "--cliente",
      );
    }
    for (const email of ["nope", " a@b.co", "a@b.co d"]) {
      await expectAxiError(ventas.run(["email", "5", "--email", email], undefined), "VALIDATION_ERROR", "--email");
    }
  });
});

describe("update, delete, archive", () => {
  const VENTA = {
    cuitclipro: "50000000016",
    fcncnd: "F",
    letra: "C",
    puntoventa: 1,
    idcuenta: 420,
    imputaciones: [{ imputa: { i: "neto", a: 21, v: 1000 } }],
  };
  const file = (body: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), "venta-")), "venta.json");
    writeFileSync(path, JSON.stringify(body));
    return path;
  };
  const run = (args: string[]) => ventas.run(args, undefined) as Promise<Record<string, unknown>>;

  test("update PUTs the whole venta to its id", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /venta/5": { id: 5 } });
    const out = await run(["update", "5", "--file", file(VENTA)]);
    expect(calls[0]).toMatchObject({ method: "PUT", auth: "Bearer jwtc-11", body: VENTA });
    expect(out).toEqual({ venta: "updated 5", help: ["Run `sosc-axi ventas view 5` to check it"] });
  });

  test("update validates, and --dry-run sends nothing", async () => {
    const calls = mockApi({});
    await expectAxiError(
      run(["update", "5", "--file", file({ ...VENTA, letra: "X", puntoventa: 0 })]),
      "VALIDATION_ERROR",
      "invalid venta: letra must be one of A, B, C, E, M, T, Z, O; puntoventa must be a positive integer",
    );
    const e = await expectAxiError(run(["update", "5"]), "VALIDATION_ERROR", "--file is required");
    expect(e.suggestions).toEqual(["sosc-axi ventas update 5 --file venta.json --dry-run"]);
    await expectAxiError(run(["update", "5", "--file", file([])]), "VALIDATION_ERROR", "(one venta)");
    const out = await run(["update", "5", "--file", file(VENTA), "--dry-run"]);
    expect(out.request).toBe("PUT /venta/5 (dry run, nothing sent)");
    expect(calls).toEqual([]);
  });

  test("delete needs --yes", async () => {
    const calls = mockApi({});
    const e = await expectAxiError(run(["delete", "5"]), "VALIDATION_ERROR", "needs --yes");
    expect(e.suggestions).toEqual([
      "Run `sosc-axi ventas view 5` to check it is the right one",
      "sosc-axi ventas delete 5 --yes",
    ]);
    expect(calls).toEqual([]);
  });

  test("delete --yes DELETEs, surfacing API refusals", async () => {
    loggedIn();
    const calls = mockApi({ "DELETE /venta/5": { id: 5 } });
    expect((await run(["delete", "5", "--yes"])).venta).toBe("deleted 5");
    expect(calls[0]!.method).toBe("DELETE");
    mockApi({ "DELETE /venta/6": { error: "Error: tiene CAE" } });
    await expectAxiError(run(["delete", "6", "--yes"]), "API_ERROR", "tiene CAE");
  });

  test("archive fails NOT_FOUND unless archivado is true", async () => {
    loggedIn();
    mockApi({ "PUT /venta/archivar/5": { archivado: false } });
    await expectAxiError(run(["archive", "5"]), "NOT_FOUND", "venta 5 not found");
  });

  test("update and delete refuse a negative, zero or missing id answer", async () => {
    loggedIn();
    const rejected = { id: -14, error: "Error: idcomprobante inválido" };
    mockApi({ "PUT /venta/5": rejected, "DELETE /venta/5": rejected });
    await expectAxiError(run(["update", "5", "--file", file(VENTA)]), "API_ERROR", /idcomprobante is invalid/);
    await expectAxiError(run(["delete", "5", "--yes"]), "API_ERROR", /idcomprobante is invalid/);
    mockApi({ "PUT /venta/5": { ok: true }, "DELETE /venta/5": { id: 0 } });
    const e = await expectAxiError(run(["update", "5", "--file", file(VENTA)]), "API_ERROR", "answered without an id");
    expect(e.suggestions).toEqual(["Check it in the same CUIT before retrying"]);
    await expectAxiError(run(["delete", "5", "--yes"]), "API_ERROR", "answered without an id");
  });

  test("archive PUTs /venta/archivar", async () => {
    loggedIn();
    const calls = mockApi({ "PUT /venta/archivar/5": { archivado: true } });
    expect((await run(["archive", "5", "--usuario", "ana@x.com"])).venta).toBe("archived 5");
    expect(calls[0]!.method).toBe("PUT");
  });

  test.each(["update", "delete", "archive", "cae", "pdf", "email"])("%s needs a numeric id", async (sub) => {
    mockApi({});
    for (const args of [[sub, "x"], [sub]]) {
      const e = await expectAxiError(run(args), "VALIDATION_ERROR", "numeric ventas id");
      expect(e.suggestions).toEqual([`sosc-axi ventas ${sub} <id>`, "Run `sosc-axi ventas` to list ids"]);
    }
  });
});
