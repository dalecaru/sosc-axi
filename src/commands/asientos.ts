import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import {
  cents,
  comprobanteId,
  createComprobante,
  isObject,
  nonFinite,
  num,
  numero,
  oneOf,
  positive,
  readBody,
  scalar,
  str,
} from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi asientos [--periodo <periodo>] [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi asientos view <id> [--body] [--usuario <email>]
       sosc-axi asientos create --file <asiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi asientos update <id> --file <asiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi asientos delete <id> --yes [--usuario <email>]
flags:
  --periodo     hoy, ayer, semana, mes (default), mes_anterior, anio (last calendar year)
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --body        print the asiento as JSON, the shape create and update take
  --file        JSON body of the asiento (PUT /asiento in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
Lists the manual asientos (journal entries) of the active CUIT (\`sosc-axi cuits use\` selects it), deleted ones
left out. Ventas, compras, cobros and pagos book their own asientos: \`view <id>\` shows those too, but they
are changed through their own command, so update and delete refuse them.
\`view <id>\` shows one asiento with its imputaciones; \`view <id> --body > a.json\` gives a JSON to edit
and pass to \`update\` (replaces the whole asiento) or \`create\` (a copy).
\`delete\` marks it deleted: the listing leaves it out, \`view\` still shows it with the date.
JSON: fecha (AAAA-MM-DD), memo, idcentrocosto (\`sosc-axi centroscosto\`), idprovinciaiibb (\`sosc-axi provincias\`),
imputaciones[] (cuid: cuenta id from \`sosc-axi cuentas\`, fd debe, fh haber, memo). Each imputacion has
either fd or fh, and the debe and haber totals must match.
examples:
  sosc-axi asientos --periodo mes_anterior
  sosc-axi asientos view 951099901
  sosc-axi asientos view 951099901 --body > asiento.json
  sosc-axi asientos create --file asiento.json --dry-run
  sosc-axi asientos update 951099901 --file asiento.json
  sosc-axi asientos delete 951099901 --yes
`;

type Asiento = { id?: unknown; fecha?: unknown; comprobante?: unknown; montototal?: unknown; memo?: unknown };
type Detalle = { cabecera?: Record<string, unknown>; imputaciones?: Record<string, unknown>[] };

/** idtipo_operacion of manual asientos; ventas, compras, cobros and pagos have their own. */
const MANUAL = 103;

async function list(args: string[]) {
  const { values } = parse("asientos", args, {
    periodo: { type: "string" },
    pagina: { type: "string" },
    registros: { type: "string" },
    usuario: { type: "string" },
  });
  const periodo = oneOf("periodo", values.periodo, ["hoy", "ayer", "semana", "mes", "mes_anterior", "anio"]) ?? "mes";
  const pagina = positive("pagina", values.pagina, 1);
  const registros = positive("registros", values.registros, 50);
  // The API reads pagina as a 1-based row offset, not a page number.
  const query = new URLSearchParams({ pagina: String((pagina - 1) * registros + 1), registros: String(registros) });

  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<{ items?: (Asiento & { eliminado?: unknown })[] }>(`/asiento/listado/${periodo}?${query}`, {
    token: jwtc,
    usuario,
  });
  const items = Array.isArray(res?.items) ? res.items : [];
  const rows = items.filter((a) => a.eliminado !== true);
  const more = items.length === registros ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {};

  if (!rows.length) {
    return { asientos: pagina > 1 ? `0 asientos on page ${pagina} (${periodo})` : `0 asientos in ${periodo}`, ...more };
  }
  return {
    cuit: cuit.cuit,
    count: `${rows.length} asientos in ${periodo}, page ${pagina}`,
    asientos: rows.map((a) => ({
      id: str(a.id),
      fecha: str(a.fecha).slice(0, 10),
      comprobante: str(a.comprobante),
      total: cents(num(a.montototal)),
      memo: str(a.memo),
    })),
    ...more,
  };
}

/** `/asiento/detalle/{id}` answers for any comprobante id, not only manual asientos. */
async function fetchDetalle(id: string, token: string, usuario: string): Promise<Detalle> {
  try {
    return (await api<Detalle>(`/asiento/detalle/${id}`, { token, usuario })) ?? {};
  } catch (error) {
    // Unknown ids answer "Imposible cargar detalles del asiento".
    if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
      throw new AxiError(`asiento ${id} not found for the active CUIT`, "NOT_FOUND", [
        "Run `sosc-axi asientos` to list ids",
      ]);
    }
    throw error;
  }
}

/** The detalle as the PUT body: same data, other names (idcuenta is cuid, montodebe fd, montohaber fh). */
const toBody = (res: Detalle) => {
  const c = res.cabecera ?? {};
  return {
    fecha: str(c.fecha).slice(0, 10),
    memo: str(c.memo),
    ...(c.idcentrocosto != null ? { idcentrocosto: str(c.idcentrocosto) } : {}),
    ...(c.idprovinciaiibb != null ? { idprovinciaiibb: str(c.idprovinciaiibb) } : {}),
    imputaciones: (res.imputaciones ?? []).map((i) => ({
      cuid: str(i.idcuenta),
      fd: cents(num(i.montodebe)),
      fh: cents(num(i.montohaber)),
      ...(str(i.memo) ? { memo: str(i.memo) } : {}),
    })),
  };
};

async function view(args: string[]) {
  const { values, positionals } = parse(
    "asientos view",
    args,
    { body: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("asientos", "view", positionals[0]);
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await fetchDetalle(id, jwtc, usuario);
  if (values.body) {
    // Raw JSON, not the usual TOON, so it can be saved, edited and passed to --file.
    process.stdout.write(`${JSON.stringify(toBody(res), null, 2)}\n`);
    return "";
  }
  const c = res.cabecera ?? {};
  return {
    id: str(c.id) || id,
    fecha: str(c.fecha).slice(0, 10),
    comprobante: numero("", c.letra, c.puntoventa, c.numero),
    centrocosto: str(c.centrocosto),
    ...(str(c.memo) ? { memo: str(c.memo) } : {}),
    // Deleting only sets fechabaja: the detalle still answers.
    ...(str(c.fechabaja) ? { deleted: str(c.fechabaja).slice(0, 10) } : {}),
    imputaciones: (res.imputaciones ?? []).map((i) => ({
      cuenta: str(i.cuenta),
      debe: cents(num(i.montodebe)),
      haber: cents(num(i.montohaber)),
    })),
  };
}

/** fd/fh as the API example sends them ("100.00") or as plain numbers. */
const amount = (v: unknown) =>
  typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : Number.NaN;

function problems(v: Record<string, unknown>) {
  const out: string[] = [];
  if (typeof v.fecha !== "string" || new Date(v.fecha).toJSON()?.slice(0, 10) !== v.fecha) {
    out.push("fecha must be AAAA-MM-DD");
  }
  if (v.memo != null && typeof v.memo !== "string") out.push("memo must be a string");
  for (const k of ["idcentrocosto", "idprovinciaiibb"]) {
    if (v[k] != null && !/^\d+$/.test(scalar(v[k]))) out.push(`${k} must be a numeric id`);
  }
  const rows = Array.isArray(v.imputaciones) ? (v.imputaciones as unknown[]) : [];
  if (rows.length < 2) out.push("imputaciones must be an array of at least 2");
  let debe = 0;
  let haber = 0;
  rows.forEach((m, i) => {
    if (!isObject(m)) {
      out.push(`imputaciones[${i}] must be an object`);
      return;
    }
    if (!/^\d+$/.test(scalar(m.cuid))) out.push(`imputaciones[${i}].cuid must be a cuenta id (sosc-axi cuentas)`);
    const fd = m.fd == null ? 0 : amount(m.fd);
    const fh = m.fh == null ? 0 : amount(m.fh);
    if (!(fd >= 0 && fh >= 0) || fd > 0 === fh > 0) {
      out.push(`imputaciones[${i}] needs either fd or fh, a positive amount`);
      return;
    }
    if (cents(fd) !== fd || cents(fh) !== fh) {
      out.push(`imputaciones[${i}] amount must have at most 2 decimals`);
      return;
    }
    debe += Math.round(fd * 100);
    haber += Math.round(fh * 100);
  });
  if (debe !== haber) out.push(`debe ${debe / 100} and haber ${haber / 100} must match`);
  const huge = nonFinite(v);
  if (huge.length) out.push(`numbers out of range: ${huge.join(", ")}`);
  return out;
}

function readAsiento(file: string | undefined, example: string) {
  const body = readBody(file, "asiento", example);
  const errors = problems(body);
  if (errors.length) throw new AxiError(`invalid asiento: ${errors.join("; ")}`, "VALIDATION_ERROR");
  return body;
}

/**
 * update and delete only touch manual asientos: the others belong to a venta, compra, cobro or pago.
 * Returns whether it is already deleted (DELETE only sets fechabaja).
 */
async function manual(id: string, token: string, usuario: string) {
  const c = (await fetchDetalle(id, token, usuario)).cabecera ?? {};
  const op = c.idtipo_operacion;
  if (num(op) !== MANUAL) {
    throw new AxiError(`${id} is not a manual asiento (idtipo_operacion ${str(op) || "unknown"})`, "VALIDATION_ERROR", [
      "Change it through `sosc-axi ventas`, `compras`, `cobros` or `pagos`",
    ]);
  }
  return Boolean(str(c.fechabaja));
}

async function create(args: string[]) {
  const { values } = parse("asientos create", args, {
    file: { type: "string" },
    "dry-run": { type: "boolean" },
    usuario: { type: "string" },
  });
  const body = readAsiento(values.file, "sosc-axi asientos create --file asiento.json --dry-run");
  if (values["dry-run"]) return { request: "PUT /asiento (dry run, nothing sent)", body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const { id } = await createComprobante({
    path: "/asiento",
    noun: "asiento",
    body,
    idKeys: ["id", "idasiento", "idcomprobante"],
    check: "Run `sosc-axi asientos` with the --periodo of its fecha to check",
    token: jwtc,
    usuario,
  });
  return { asiento: `created ${id}`, help: [`Run \`sosc-axi asientos view ${id}\` to check it`] };
}

async function update(args: string[]) {
  const { values, positionals } = parse(
    "asientos update",
    args,
    { file: { type: "string" }, "dry-run": { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("asientos", "update", positionals[0]);
  // The API docs ask for the idcomprobante of the asiento in the body too, not only in the path.
  const body = {
    ...readAsiento(values.file, `sosc-axi asientos update ${id} --file asiento.json --dry-run`),
    idcomprobante: id,
  };
  if (values["dry-run"]) return { request: `PUT /asiento/${id} (dry run, nothing sent)`, body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await manual(id, jwtc, usuario)) {
    throw new AxiError(`asiento ${id} is deleted`, "VALIDATION_ERROR", [
      "Create a new one: `sosc-axi asientos create --file asiento.json`",
    ]);
  }
  await api(`/asiento/${id}`, { method: "PUT", token: jwtc, usuario, body });
  return { asiento: `updated ${id}`, help: [`Run \`sosc-axi asientos view ${id}\` to check it`] };
}

async function remove(args: string[]) {
  const { values, positionals } = parse(
    "asientos delete",
    args,
    { yes: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("asientos", "delete", positionals[0]);
  if (!values.yes) {
    throw new AxiError(`deleting asiento ${id} needs --yes`, "VALIDATION_ERROR", [
      `Run \`sosc-axi asientos view ${id}\` to check it is the right one`,
      `sosc-axi asientos delete ${id} --yes`,
    ]);
  }
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await manual(id, jwtc, usuario)) return { asiento: `${id} already deleted (no-op)` };
  await api(`/asiento/${id}`, { method: "DELETE", token: jwtc, usuario });
  return { asiento: `deleted ${id}` };
}

const SUBCOMMANDS = new Map<string, (args: string[]) => ReturnType<Command["run"]>>(
  Object.entries({ view, create, update, delete: remove }),
);

export const asientos: Command = {
  name: "asientos",
  summary: "List manual asientos (journal entries) of the active CUIT; view, create, update and delete manage them",
  help,
  module: "asiento",
  run: (args) => SUBCOMMANDS.get(args[0] ?? "")?.(args.slice(1)) ?? list(args),
};
