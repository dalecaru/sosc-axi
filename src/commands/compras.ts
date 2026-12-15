import { randomUUID } from "node:crypto";
import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import {
  amount,
  asientoDetalle,
  cents,
  checkTipo,
  comprobanteId,
  createComprobante,
  type Detalle,
  detalle,
  FACTURA,
  facturaProblems,
  isObject,
  listado,
  num,
  readBody,
  scalar,
  str,
  writeComprobante,
} from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi compras [--periodo <periodo> | --desde <fecha> --hasta <fecha>] [--proveedor <id>]
                      [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi compras [--numero <n>[-<n>]] [--puntoventa <n>,...] [--tipo <tipo>,...] [--proveedor <id>,...]
                      [--desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi compras view <id> [--body] [--usuario <email>]
       sosc-axi compras create --file <compra.json | -> [--dry-run] [--usuario <email>]
       sosc-axi compras update <id> --file <compra.json | -> [--dry-run] [--usuario <email>]
       sosc-axi compras delete <id> --yes [--usuario <email>]
flags:
  --periodo     hoy, ayer, semana, mes (default), mes_anterior
                semana and mes include future records, with no upper date limit
  --desde/--hasta AAAA-MM-DD date range, instead of --periodo
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --numero      número or range, e.g. 33 or 30-40
  --puntoventa  punto de venta numbers of the proveedor, comma-separated
  --tipo        F, C (nota de crédito), D (nota de débito), R (recibo), comma-separated
  --proveedor   proveedor ids (\`sosc-axi clientes\`), comma-separated
  --body        print the compra as JSON, the shape create and update take
  --file        JSON body of the compra (PUT /compra in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
Lists the purchases of the active CUIT (\`sosc-axi cuits use\` selects it).
A single --proveedor can filter the listing by --periodo or --desde/--hasta.
--numero, --puntoventa, --tipo or multiple proveedores search --desde/--hasta (default this month),
without --periodo.
\`view <id> --body > compra.json\` gives a JSON to edit and pass to \`update\` (replaces the whole compra)
or \`create\` (a copy; \`uniqueid\`, generated unless the JSON has one, keeps a retry from creating it twice).
The API does not return fechaiva, so --body sets it to fecha: fix it if the compra goes to another IVA period.
\`delete\` marks it deleted: the listing leaves it out, \`view\` still shows it with the date.
The API refuses dates on or before fechacorte_gestion (see /cuit/parametros), or if the CUIT
requires owner or EXTRAFULL access to delete and the user has neither.
JSON: fecha and fechaiva (AAAA-MM-DD), idclipro (\`sosc-axi clientes\`) or cuitclipro,
fcncnd (F, C, D, R), letra (A, B, C, E, M, O), puntoventa, numero, idcuenta (main cuenta), idcentrocosto,
idprovinciaiibb, memo, referencia, descuento, uniqueid, controlainconsistencia,
imputaciones[]: {cuid, imputa: [{i, a, v, cuid}]} or a single line object in imputa.
Line fields: i concepto (neto, nogravado, percepcioniva, percepcioniibb, percepcionotra),
a IVA rate, v amount, cuid (cuenta id from \`sosc-axi cuentas\`). A row without its own cuid
is booked on the cuid of the first imputacion, so give each row the cuid of its cuenta.
productos[] (id, u unit, fc quantity, fu unit price, fa IVA rate, optional cuid cuenta id)
examples:
  sosc-axi compras
  sosc-axi compras --periodo mes_anterior
  sosc-axi compras --periodo mes --proveedor 82
  sosc-axi compras --desde 2026-01-01 --hasta 2026-03-31 --pagina 2
  sosc-axi compras --proveedor 8769368 --desde 2026-01-01 --hasta 2026-06-30
  sosc-axi compras view 931760031
  sosc-axi compras view 931760031 --body > compra.json
  sosc-axi compras create --file compra.json --dry-run
  sosc-axi compras update 931760031 --file compra.json
  sosc-axi compras delete 931760031 --yes
`;

const TIPO = { command: "compras", noun: "compra", op: 4 } as const;
const compraId = (id: string | undefined, sub: string) => comprobanteId("compras", sub, id);

function read(file: string | undefined, example: string) {
  const body = readBody(file, "compra", example);
  const errors = facturaProblems(body, "compra");
  if (errors.length) throw new AxiError(`invalid compra: ${errors.join("; ")}`, "VALIDATION_ERROR");
  return body;
}

/**
 * The /compra/detalle as the PUT body: its imputaciones grouped by cuenta. The amount is montodebe, or
 * montohaber for notas de crédito; the other side is 0 or its negative (the API books some rows on both).
 * Each row carries its cuid: the API books rows without one on the first imputacion's cuid, whatever
 * imputacion they are in (live-tested: a percepción in a second imputacion landed on the first cuenta).
 */
function toBody(res: Detalle, compra: string) {
  const fail = (reason: string): never => {
    throw new AxiError(`compra ${compra} can't export --body: ${reason}`, "VALIDATION_ERROR", [
      `Run \`sosc-axi compras view ${compra}\` to see it`,
    ]);
  };
  const c = res.cabecera ?? {};
  const [side, other] = str(c.fcncnd) === "C" ? ["montohaber", "montodebe"] : ["montodebe", "montohaber"];
  const pending = res.productos?.length ? new Map<string, number[]>() : undefined;
  const productos =
    pending &&
    res.productos?.map((p, index) => {
      if (!isObject(p)) return fail(`productos[${index}] must be an object`);
      const id = amount(p.idproducto);
      const u = amount(p.idunidad);
      const cuenta = amount(p.idcuenta);
      if ([id, u, cuenta].some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        return fail(`productos[${index}] needs valid idproducto, idunidad and idcuenta`);
      }
      const cuid = String(cuenta);
      const fc = amount(p.cantidad);
      const fu = amount(p.unitario);
      const fa = amount(p.alicuota);
      const total = fc * fu;
      if (!Number.isFinite(total) || !(total > 0 && fc > 0 && fu > 0)) {
        return fail(`productos[${index}] needs positive cantidad and unitario`);
      }
      if (!Number.isFinite(fa)) return fail(`productos[${index}] needs a valid alicuota`);
      const key = `${cuid}:${fa}`;
      const values = pending.get(key);
      if (values) values.push(total);
      else pending.set(key, [total]);
      return { id, u, cuid, fc, fu, fa };
    });
  const imputaciones = new Map<string, { imputa: { i: string; a: number; v: number; cuid: string }[]; cuid: string }>();
  for (const r of res.imputaciones ?? []) {
    const cuid = str(r.idcuenta);
    const i = str(r.identificador);
    const v = num(r[side]);
    const opposite = num(r[other]);
    // #77: PUT regenerates the product's neto. Consume one matching row per product, not every row
    // on that cuenta/rate: separately booked neto can share both. Allow float error, not cent rounding.
    if (pending && i === "neto" && opposite === 0) {
      const key = `${cuid}:${amount(r.alicuota)}`;
      const values = pending.get(key);
      if (values) {
        const match = values.findIndex((total) => Math.abs(v - total) <= Math.min(4 * Number.EPSILON * total, 0.005));
        if (match !== -1) {
          values[match] = values[values.length - 1]!;
          values.pop();
          if (!values.length) pending.delete(key);
          continue;
        }
      }
    }
    const row = imputaciones.get(cuid) ?? { imputa: [], cuid };
    const value = v || opposite;
    row.imputa.push({ i, a: num(r.alicuota), v: productos ? value : cents(value), cuid });
    imputaciones.set(cuid, row);
  }
  if (pending?.size) fail("could not match each product to its generated neto imputacion");
  const id = (v: unknown) => (v != null ? str(v) : undefined);
  const fecha = str(c.fecha).slice(0, 10);
  const body = {
    fecha,
    fechaiva: fecha,
    idclipro: id(c.idclipro),
    fcncnd: str(c.fcncnd),
    letra: str(c.letra),
    puntoventa: num(c.puntoventa),
    numero: num(c.numero),
    idcuenta: id(c.idcuenta),
    idcentrocosto: id(c.idcentrocosto),
    idprovinciaiibb: id(c.idprovinciaiibb),
    memo: scalar(c.memo),
    referencia: scalar(c.referencia),
    ...(c.descuento != null ? { descuento: num(c.descuento) } : {}),
    ...(productos ? { productos } : {}),
    imputaciones: [...imputaciones.values()],
  };
  if (productos) {
    const errors = facturaProblems(body, "compra");
    if (errors.length) fail(errors.join("; "));
  }
  return body;
}

async function view(args: string[]) {
  if (!args.includes("--body")) {
    const out = await detalle({ command: "compras", party: "proveedor", base: "/compra", args });
    // /compra/detalle leaves out fechabaja (set by DELETE); the asiento detalle has it.
    const { values } = parse("compras view", args, { usuario: { type: "string" } }, 1);
    const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
    const baja = str((await asientoDetalle(out.id, "compras", jwtc, usuario)).cabecera?.fechabaja);
    return baja ? { ...out, deleted: baja.slice(0, 10) } : out;
  }
  const { values, positionals } = parse(
    "compras view",
    args,
    { body: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = compraId(positionals[0], "view");
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  let res: Detalle;
  try {
    res = (await api<Detalle>(`/compra/detalle/${id}`, { token: jwtc, usuario })) ?? {};
  } catch (error) {
    if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
      throw new AxiError(`compra ${id} not found for the active CUIT`, "NOT_FOUND", [
        "Run `sosc-axi compras` to list ids",
      ]);
    }
    throw error;
  }
  // Raw JSON, not the usual TOON, so it can be saved, edited and passed to --file.
  process.stdout.write(`${JSON.stringify(toBody(res, id), null, 2)}\n`);
  return "";
}

async function create(args: string[]) {
  const { values } = parse("compras create", args, {
    file: { type: "string" },
    "dry-run": { type: "boolean" },
    usuario: { type: "string" },
  });
  const compra = read(values.file, "sosc-axi compras create --file compra.json --dry-run");
  const body = { ...compra, uniqueid: (compra.uniqueid as string | undefined) ?? randomUUID() };
  if (values["dry-run"]) return { request: "PUT /compra (dry run, nothing sent)", body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const { id } = await createComprobante({
    path: "/compra",
    noun: "compra",
    body,
    idKeys: ["id"],
    check: "Run `sosc-axi compras` with the dates of its fecha to check",
    token: jwtc,
    usuario,
  });
  return {
    compra: `created ${id}`,
    id,
    uniqueid: body.uniqueid,
    help: [`Run \`sosc-axi compras view ${id}\` to check it`],
  };
}

async function update(args: string[]) {
  const { values, positionals } = parse(
    "compras update",
    args,
    { file: { type: "string" }, "dry-run": { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = compraId(positionals[0], "update");
  const body = read(values.file, `sosc-axi compras update ${id} --file compra.json --dry-run`);
  if (values["dry-run"]) return { request: `PUT /compra/${id} (dry run, nothing sent)`, body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await checkTipo({ id, ...TIPO }, jwtc, usuario)) {
    throw new AxiError(`compra ${id} is deleted`, "VALIDATION_ERROR", [
      "Create a new one: `sosc-axi compras create --file compra.json`",
    ]);
  }
  await writeComprobante(`/compra/${id}`, { method: "PUT", token: jwtc, usuario, body });
  return { compra: `updated ${id}`, help: [`Run \`sosc-axi compras view ${id}\` to check it`] };
}

async function remove(args: string[]) {
  const { values, positionals } = parse(
    "compras delete",
    args,
    { yes: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = compraId(positionals[0], "delete");
  if (!values.yes) {
    throw new AxiError(`deleting compra ${id} needs --yes`, "VALIDATION_ERROR", [
      `Run \`sosc-axi compras view ${id}\` to check it is the right one`,
      `sosc-axi compras delete ${id} --yes`,
    ]);
  }
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await checkTipo({ id, ...TIPO }, jwtc, usuario)) return { compra: `${id} already deleted (no-op)` };
  await writeComprobante(`/compra/${id}`, { method: "DELETE", token: jwtc, usuario });
  return { compra: `deleted ${id}` };
}

const SUBCOMMANDS = new Map(Object.entries({ view, create, update, delete: remove }));

export const compras: Command = {
  name: "compras",
  summary: "List and view purchases of the active CUIT; create, update and delete record them",
  help,
  module: "Compras",
  run: (args) =>
    SUBCOMMANDS.get(args[0] ?? "")?.(args.slice(1)) ??
    listado({
      command: "compras",
      party: "proveedor",
      args,
      path: (periodo) => `/compra/listado/${periodo}`,
      consulta: { path: "/compra/consulta", tipos: FACTURA.compra.fcncnd, singlePartyInListing: true },
    }),
};
