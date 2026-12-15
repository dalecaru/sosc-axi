import { randomUUID } from "node:crypto";
import { closeSync, fchmodSync, openSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import {
  comprobanteId,
  createComprobante,
  detalle,
  FACTURA,
  facturaProblems,
  listado,
  oneOf,
  readBody,
  scalar,
  str,
  writeComprobante,
} from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const MODOS = ["facturas", "borradores", "notascredito", "todas"];
const CAES = ["todas", "concae", "sincae"];

const help = `usage: sosc-axi ventas [--modo <modo>] [--cae <filtro>] [--periodo <periodo> | --desde <fecha> --hasta <fecha>]
                     [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi ventas [--numero <n>[-<n>]] [--puntoventa <n>,...] [--tipo <tipo>,...] [--cliente <id>,...]
                     [--desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi ventas view <id> [--usuario <email>]
       sosc-axi ventas create --file <venta.json | -> [--cae] [--dry-run] [--usuario <email>]
       sosc-axi ventas update <id> --file <venta.json | -> [--dry-run] [--usuario <email>]
       sosc-axi ventas delete <id> --yes [--usuario <email>]
       sosc-axi ventas archive <id> [--usuario <email>]
       sosc-axi ventas cae <id> [--usuario <email>]
       sosc-axi ventas pdf <id> [--output <file | ->] [--usuario <email>]
       sosc-axi ventas email <id>... [--email <address>] [--cliente <idcliente>] [--usuario <email>]
flags:
  --modo        facturas (default), borradores, notascredito, todas
  --cae         listing: todas (default), concae, sincae; create: ask AFIP for the CAE
  --periodo     hoy, ayer, semana, mes (default), mes_anterior
                semana and mes include future records, with no upper date limit
  --desde/--hasta AAAA-MM-DD date range, instead of --periodo
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --numero      número or range, e.g. 102 or 100-110
  --puntoventa  punto de venta numbers, comma-separated
  --tipo        F, C (nota de crédito), D (nota de débito), comma-separated
  --cliente     listing: cliente ids (\`sosc-axi clientes\`); email: cliente id, instead of looking it up
  --file        JSON body of the venta (PUT /venta in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
  --output      PDF file (default <id>.pdf), - writes to stdout
  --email       recipient (default the email on file of the cliente)
Lists the sales of the active CUIT (\`sosc-axi cuits use\` selects it).
--numero, --puntoventa, --tipo and --cliente search the dates of --desde/--hasta (default this month),
without --periodo, --modo or --cae.
\`create\` issues a real fiscal document: try --dry-run first. Without --cae the venta is saved
without a CAE; \`uniqueid\` (generated unless the JSON has one) keeps a retry from creating it twice.
\`update\` replaces the venta with the whole JSON (\`view\` does not print it in this shape).
The API clears uniqueid on update and will not modify a comprobante with a CAE or a remito linked to a venta with a CAE.
\`delete\` removes the venta; SOS Contador decides whether one with a CAE can be deleted.
The API refuses dates on or before fechacorte_gestion (see /cuit/parametros), or if the CUIT
requires owner or EXTRAFULL access to delete and the user has neither.
JSON: fecha, fechadesde/fechahasta (AAAA-MM-DD), idclipro or cuitclipro, idcuenta (main cuenta),
idcentrocosto, idprovinciaiibb, fcncnd (F, C, D), letra (A, B, C, E, M, T, Z for tiques, O for otros),
puntoventa, numero (0 = next number), numerohasta, moneda (ARS or USD), montotipocambio,
memo, referencia, descuento, uniqueid.
imputaciones[]: {cuid, imputa: [{i, a, v, cuid}]} or a single line object in imputa.
Line fields: i concepto (neto, nogravado, exento, percepcioniva, percepcioniibb, percepcionotra),
a IVA rate, v amount, optional cuid (defaults to the group's cuid, then idcuenta).
productos[]: id, u unit, fc quantity, fu unit price, fa IVA rate, fi (neto, nogravado, exento),
cuid cuenta id, idcentro cost center id, codact activity code.
examples:
  sosc-axi ventas
  sosc-axi ventas --periodo mes_anterior --cae sincae
  sosc-axi ventas --modo notascredito --desde 2026-01-01 --hasta 2026-03-31
  sosc-axi ventas --cliente 25101884 --desde 2026-01-01 --hasta 2026-06-30
  sosc-axi ventas --puntoventa 5 --tipo F --numero 100-110
  sosc-axi ventas view 933742304
  sosc-axi ventas create --file venta.json --dry-run
  sosc-axi ventas create --file venta.json --cae
  sosc-axi ventas update 933742304 --file venta.json --dry-run
  sosc-axi ventas delete 933742304 --yes
  sosc-axi ventas archive 933742304
  sosc-axi ventas cae 933742304
  sosc-axi ventas pdf 933742304 --output factura.pdf
  sosc-axi ventas email 933742304 --email ana@example.com
`;

const problems = (v: Record<string, unknown>) => facturaProblems(v, "venta");

async function create(args: string[]) {
  const { values } = parse("ventas create", args, {
    file: { type: "string" },
    cae: { type: "boolean" },
    "dry-run": { type: "boolean" },
    usuario: { type: "string" },
  });
  const venta = readBody(values.file, "venta", "sosc-axi ventas create --file venta.json --dry-run");
  const errors = problems(venta);
  if (errors.length) throw new AxiError(`invalid venta: ${errors.join("; ")}`, "VALIDATION_ERROR");
  const body = {
    ...venta,
    obtienecae: Boolean(values.cae),
    uniqueid: (venta.uniqueid as string | undefined) ?? randomUUID(),
  };
  if (values["dry-run"]) return { request: "PUT /venta (dry run, nothing sent)", body };

  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const { id } = await createComprobante({
    path: "/venta",
    noun: "venta",
    body,
    idKeys: ["id", "idventa", "idcomprobante"],
    check: "Run `sosc-axi ventas --periodo hoy` to check",
    token: jwtc,
    usuario,
  });
  const as = values.usuario ? ` --usuario ${values.usuario}` : "";
  return {
    venta: `created ${id}${values.cae ? ", CAE requested" : " without CAE"}`,
    id,
    uniqueid: body.uniqueid,
    help: [
      `Run \`sosc-axi ventas cae ${id}${as}\` to check the CAE`,
      `Run \`sosc-axi ventas pdf ${id}${as}\` to download the PDF`,
      `Run \`sosc-axi ventas email ${id}${as}\` to email it to the cliente`,
    ],
  };
}

async function cae(args: string[]) {
  const { values, positionals } = parse("ventas cae", args, { usuario: { type: "string" } }, 1);
  const id = ventaId(positionals[0], "cae");
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const o = await api<Record<string, unknown> | null>(`/cae/status/${id}`, { token: jwtc, usuario });
  const as = values.usuario ? ` --usuario ${values.usuario}` : "";
  // CaeGet: { obtenido, cae, cae_obtener, cae_error }; the vencimiento only lives in /venta/detalle.
  if (typeof o?.obtenido !== "boolean") {
    throw new AxiError(`SOS Contador returned no CAE status for venta ${id}`, "API_ERROR", [
      `Run \`sosc-axi ventas view ${id}${as}\` to check the venta exists`,
    ]);
  }
  const cae = typeof o.cae === "string" ? o.cae.trim() : "";
  const error = str(o.cae_error);
  if (o.obtenido && cae) {
    const d = await api<{ cabecera?: { caevencimiento?: unknown } }>(`/venta/detalle/${id}`, { token: jwtc, usuario });
    const vencimiento = str(d?.cabecera?.caevencimiento).slice(0, 10) || "unavailable";
    return { id, status: "authorized", cae, vencimiento };
  }
  if (error) return { id, status: "rejected", error };
  if (o.cae_obtener)
    return { id, status: "pending", help: [`Run \`sosc-axi ventas cae ${id}${as}\` again in a moment`] };
  return { id, status: "not requested" };
}

async function pdf(args: string[]) {
  const { values, positionals } = parse(
    "ventas pdf",
    args,
    { output: { type: "string" }, usuario: { type: "string" } },
    1,
  );
  const id = ventaId(positionals[0], "pdf");
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<unknown>(`/venta/pdf/${id}`, { token: jwtc, usuario, binary: true });
  if (!Buffer.isBuffer(res) || res.subarray(0, 5).toString() !== "%PDF-") {
    throw new AxiError(`SOS Contador returned no PDF for venta ${id}`, "API_ERROR", [
      `Run \`sosc-axi ventas view ${id}\` to check the venta exists`,
    ]);
  }
  if (values.output === "-") {
    process.stdout.write(res);
    return "";
  }
  const file = resolve(values.output ?? `${id}.pdf`);
  const fd = openSync(file, "w", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, res);
  } finally {
    closeSync(fd);
  }
  return { pdf: `venta ${id} saved to ${file}`, bytes: res.length };
}

async function email(args: string[]) {
  const { values, positionals } = parse(
    "ventas email",
    args,
    { email: { type: "string" }, cliente: { type: "string" }, usuario: { type: "string" } },
    Number.POSITIVE_INFINITY,
  );
  const ids = positionals.length ? positionals.map((id) => ventaId(id, "email")) : [ventaId(undefined, "email")];
  if (values.cliente !== undefined && !/^\d+$/.test(values.cliente)) {
    throw new AxiError("--cliente must be a numeric cliente id", "VALIDATION_ERROR");
  }
  if (values.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    throw new AxiError("--email must be an email address", "VALIDATION_ERROR");
  }
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);

  let cliente = values.cliente;
  if (cliente === undefined) {
    const found = new Set<string>();
    for (const id of ids) {
      const res = await api<{ cabecera?: { idclipro?: unknown } }>(`/venta/detalle/${id}`, { token: jwtc, usuario });
      const idclipro = scalar(res?.cabecera?.idclipro);
      if (!/^\d+$/.test(idclipro)) {
        throw new AxiError(`SOS Contador returned no cliente for venta ${id}`, "VALIDATION_ERROR", [
          "Pass the cliente id with `--cliente <idcliente>` (`sosc-axi clientes` lists them)",
        ]);
      }
      found.add(idclipro);
    }
    if (found.size > 1) {
      throw new AxiError("the ventas belong to different clientes, email them separately", "VALIDATION_ERROR");
    }
    cliente = [...found][0];
  }

  const res = await api<{ encolado?: unknown }>("/email/enviar", {
    method: "POST",
    token: jwtc,
    usuario,
    body: {
      comprobantes: ids.map(Number),
      idcliente: Number(cliente),
      ...(values.email ? { email: values.email } : {}),
    },
  });
  if (res?.encolado !== true) {
    throw new AxiError("SOS Contador did not queue the email", "API_ERROR");
  }
  const what = `${ids.length > 1 ? "ventas" : "venta"} ${ids.join(", ")}`;
  return { email: `queued ${what} to ${values.email ?? `the email on file of cliente ${cliente}`}` };
}

const ventaId = (id: string | undefined, sub: string) => comprobanteId("ventas", sub, id);

async function update(args: string[]) {
  const { values, positionals } = parse(
    "ventas update",
    args,
    { file: { type: "string" }, "dry-run": { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = ventaId(positionals[0], "update");
  const body = readBody(values.file, "venta", `sosc-axi ventas update ${id} --file venta.json --dry-run`);
  const errors = problems(body);
  if (errors.length) throw new AxiError(`invalid venta: ${errors.join("; ")}`, "VALIDATION_ERROR");
  if (values["dry-run"]) return { request: `PUT /venta/${id} (dry run, nothing sent)`, body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  await writeComprobante(`/venta/${id}`, { method: "PUT", token: jwtc, usuario, body });
  return { venta: `updated ${id}`, help: [`Run \`sosc-axi ventas view ${id}\` to check it`] };
}

async function remove(args: string[]) {
  const { values, positionals } = parse(
    "ventas delete",
    args,
    { yes: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = ventaId(positionals[0], "delete");
  if (!values.yes) {
    throw new AxiError(`deleting venta ${id} needs --yes`, "VALIDATION_ERROR", [
      `Run \`sosc-axi ventas view ${id}\` to check it is the right one`,
      `sosc-axi ventas delete ${id} --yes`,
    ]);
  }
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  await writeComprobante(`/venta/${id}`, { method: "DELETE", token: jwtc, usuario });
  return { venta: `deleted ${id}` };
}

async function archive(args: string[]) {
  const { values, positionals } = parse("ventas archive", args, { usuario: { type: "string" } }, 1);
  const id = ventaId(positionals[0], "archive");
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<{ archivado?: unknown }>(`/venta/archivar/${id}`, { method: "PUT", token: jwtc, usuario });
  if (res?.archivado !== true) {
    throw new AxiError(`venta ${id} not found for the active CUIT`, "NOT_FOUND");
  }
  return { venta: `archived ${id}` };
}

const SUBCOMMANDS = new Map<string, (args: string[]) => ReturnType<Command["run"]>>(
  Object.entries({ create, update, delete: remove, archive, cae, pdf, email }),
);

export const ventas: Command = {
  name: "ventas",
  summary: "List and view sales of the active CUIT; create, update, delete, archive, cae, pdf and email manage them",
  help,
  module: "Ventas",
  run: (args) => {
    const sub = SUBCOMMANDS.get(args[0]!);
    if (sub) return sub(args.slice(1));
    return args[0] === "view"
      ? detalle({ command: "ventas", party: "cliente", base: "/venta", args: args.slice(1) })
      : listado({
          command: "ventas",
          party: "cliente",
          args,
          flags: { modo: { type: "string" }, cae: { type: "string" } },
          consulta: { path: "/venta/consulta", tipos: FACTURA.venta.fcncnd },
          path: (periodo, v) =>
            `/venta/listado/${oneOf("modo", v.modo, MODOS) ?? "facturas"}/${periodo}/${oneOf("cae", v.cae, CAES) ?? "todas"}`,
        });
  },
};
