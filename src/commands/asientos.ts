import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import {
  asientoBody,
  asientoDetalle,
  asientoProblems,
  cents,
  comprobanteId,
  createComprobante,
  dateRange,
  nextDay,
  num,
  numero,
  oneOf,
  positive,
  readBody,
  str,
  writeComprobante,
} from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi asientos [--periodo <periodo> | --desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi asientos view <id> [--body] [--usuario <email>]
       sosc-axi asientos create --file <asiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi asientos update <id> --file <asiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi asientos delete <id> --yes [--usuario <email>]
flags:
  --periodo     hoy, ayer, semana, mes (default), mes_anterior, anio (this calendar year)
                semana and mes include future records, with no upper date limit
  --desde       start date (AAAA-MM-DD, inclusive; requires --hasta)
  --hasta       end date (AAAA-MM-DD, inclusive; cannot combine the range with --periodo)
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --body        print the asiento as JSON, the shape create and update take
  --file        JSON body of the asiento (PUT /asiento in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
Lists the manual asientos (journal entries) of the active CUIT (\`sosc-axi cuits use\` selects it), deleted ones
left out. Ventas, compras, cobros, pagos and movimientos book their own asientos: \`view <id>\` shows those
too, but they are changed through their own command, so update and delete refuse them. Cash and bank moves
(deposits, transfers) go in \`sosc-axi movimientos\`, so they show in the web Movimiento de fondos screen.
\`view <id>\` shows one asiento with its imputaciones; \`view <id> --body > a.json\` gives a JSON to edit
and pass to \`update\` (replaces the whole asiento) or \`create\` (a copy).
\`delete\` marks it deleted: the listing leaves it out, \`view\` still shows it with the date.
The API requires the asiento date to be after both fechacorte_contabilidad and fechacorte_gestion
(see /cuit/parametros). The CLI does not request permanent deletion; the API may require owner or EXTRAFULL
access for that second DELETE.
JSON: fecha (AAAA-MM-DD), memo, idcentrocosto (\`sosc-axi centroscosto\`), idprovinciaiibb (\`sosc-axi provincias\`),
imputaciones[] (cuid: cuenta id from \`sosc-axi cuentas\`, fd debe, fh haber, memo). Each imputacion has
either fd or fh, and the debe and haber totals must match.
examples:
  sosc-axi asientos --periodo mes_anterior
  sosc-axi asientos --desde 2026-09-01 --hasta 2026-09-30
  sosc-axi asientos view 951099901
  sosc-axi asientos view 951099901 --body > asiento.json
  sosc-axi asientos create --file asiento.json --dry-run
  sosc-axi asientos update 951099901 --file asiento.json
  sosc-axi asientos delete 951099901 --yes
`;

type Asiento = { id?: unknown; fecha?: unknown; comprobante?: unknown; montototal?: unknown; memo?: unknown };

/** idtipo_operacion of manual asientos; ventas, compras, cobros and pagos have their own. */
const MANUAL = 103;

async function list(args: string[]) {
  const { values } = parse("asientos", args, {
    periodo: { type: "string" },
    desde: { type: "string" },
    hasta: { type: "string" },
    pagina: { type: "string" },
    registros: { type: "string" },
    usuario: { type: "string" },
  });
  const range = dateRange(values, "periodo", "asientos");
  const periodo = range
    ? "entre_fechas"
    : (oneOf("periodo", values.periodo, ["hoy", "ayer", "semana", "mes", "mes_anterior", "anio"]) ?? "mes");
  const pagina = positive("pagina", values.pagina, 1);
  const registros = positive("registros", values.registros, 50);
  // The API reads pagina as a 1-based row offset, not the page number the spec says (re-checked live in #77).
  const query = new URLSearchParams({ pagina: String((pagina - 1) * registros + 1), registros: String(registros) });
  if (range) {
    query.set("fecha_desde", range.from);
    // As with comprobante listings, the API excludes fecha_hasta itself.
    query.set("fecha_hasta", nextDay(range.to));
  }

  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<{ items?: (Asiento & { eliminado?: unknown })[] }>(`/asiento/listado/${periodo}?${query}`, {
    token: jwtc,
    usuario,
  });
  const items = Array.isArray(res?.items) ? res.items : [];
  const rows = items.filter((a) => a.eliminado !== true);
  const more = items.length === registros ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {};

  const when = range ? `${range.from} to ${range.to}` : periodo;
  if (!rows.length) {
    return { asientos: pagina > 1 ? `0 asientos on page ${pagina} (${when})` : `0 asientos in ${when}`, ...more };
  }
  return {
    cuit: cuit.cuit,
    count: `${rows.length} asientos in ${when}, page ${pagina}`,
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

async function view(args: string[]) {
  const { values, positionals } = parse(
    "asientos view",
    args,
    { body: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("asientos", "view", positionals[0]);
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await asientoDetalle(id, "asientos", jwtc, usuario);
  if (values.body) {
    // Raw JSON, not the usual TOON, so it can be saved, edited and passed to --file.
    process.stdout.write(`${JSON.stringify(asientoBody(res), null, 2)}\n`);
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

function readAsiento(file: string | undefined, example: string) {
  const body = readBody(file, "asiento", example);
  const errors = asientoProblems(body);
  if (errors.length) throw new AxiError(`invalid asiento: ${errors.join("; ")}`, "VALIDATION_ERROR");
  return body;
}

/**
 * update and delete only touch manual asientos: the others belong to a venta, compra, cobro or pago.
 * Returns whether it is already deleted (DELETE only sets fechabaja).
 */
async function manual(id: string, token: string, usuario: string) {
  const c = (await asientoDetalle(id, "asientos", token, usuario)).cabecera ?? {};
  const op = c.idtipo_operacion;
  if (num(op) !== MANUAL) {
    throw new AxiError(`${id} is not a manual asiento (idtipo_operacion ${str(op) || "unknown"})`, "VALIDATION_ERROR", [
      "Change it through `sosc-axi ventas`, `compras`, `cobros`, `pagos` or `movimientos` (idtipo_operacion 3)",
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
  const body = readAsiento(values.file, `sosc-axi asientos update ${id} --file asiento.json --dry-run`);
  if (values["dry-run"]) return { request: `PUT /asiento/${id} (dry run, nothing sent)`, body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await manual(id, jwtc, usuario)) {
    throw new AxiError(`asiento ${id} is deleted`, "VALIDATION_ERROR", [
      "Create a new one: `sosc-axi asientos create --file asiento.json`",
    ]);
  }
  await writeComprobante(`/asiento/${id}`, { method: "PUT", token: jwtc, usuario, body });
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
  await writeComprobante(`/asiento/${id}`, { method: "DELETE", token: jwtc, usuario });
  return { asiento: `deleted ${id}` };
}

const SUBCOMMANDS = new Map<string, (args: string[]) => ReturnType<Command["run"]>>(
  Object.entries({ view, create, update, delete: remove }),
);

export const asientos: Command = {
  name: "asientos",
  summary: "List manual asientos (journal entries) of the active CUIT; view, create, update and delete manage them",
  help,
  module: "Asientos",
  run: (args) => SUBCOMMANDS.get(args[0]!)?.(args.slice(1)) ?? list(args),
};
