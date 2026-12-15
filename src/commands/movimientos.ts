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
  type Detalle,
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

const help = `usage: sosc-axi movimientos [--periodo <periodo>] [--pagina <n>] [--registros <n>] [--usuario <email>]
       sosc-axi movimientos view <id> [--body] [--usuario <email>]
       sosc-axi movimientos create --file <movimiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi movimientos update <id> --file <movimiento.json | -> [--dry-run] [--usuario <email>]
       sosc-axi movimientos delete <id> --yes [--usuario <email>]
       sosc-axi movimientos archive <id> [--usuario <email>]
flags:
  --periodo     hoy, ayer, semana, mes (default), mes_anterior, anio (this calendar year)
                semana and mes include future records, with no upper date limit
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --body        print the movimiento as JSON, the shape create and update take
  --file        JSON body of the movimiento (PUT /movimiento in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
Lists the movimientos de fondos (funds movements, comprobante letra T) of the active CUIT (\`sosc-axi cuits use\`
selects it), deleted ones left out. Use movimientos for cash and bank moves (deposits, withdrawals, transfers
between caja and banco accounts): they show in the web Movimiento de fondos screen. Other journal entries go
in \`sosc-axi asientos\`, which that screen does not show.
\`view <id>\` shows one movimiento with its imputaciones; \`view <id> --body > m.json\` gives a JSON to edit
and pass to \`update\` (replaces the whole movimiento) or \`create\` (a copy).
\`delete\` marks it deleted: the listing leaves it out, \`view\` still answers. \`archive\` hides it in the web app.
The API refuses dates on or before fechacorte_gestion (see /cuit/parametros), or if the CUIT
requires owner or EXTRAFULL access to delete and the user has neither.
JSON: fecha (AAAA-MM-DD), memo, idcentrocosto (\`sosc-axi centroscosto\`), idprovinciaiibb (\`sosc-axi provincias\`),
imputaciones[] (cuid: cuenta id from \`sosc-axi cuentas\`, fd debe, fh haber, memo). Each imputacion has
either fd or fh, and the debe and haber totals must match. fecha must be after the CUIT's fechacorte_gestion.
examples:
  sosc-axi movimientos --periodo mes_anterior
  sosc-axi movimientos view 527400823
  sosc-axi movimientos view 527400823 --body > movimiento.json
  sosc-axi movimientos create --file movimiento.json --dry-run
  sosc-axi movimientos update 527400823 --file movimiento.json
  sosc-axi movimientos delete 527400823 --yes
  sosc-axi movimientos archive 527400823
`;

/** idtipo_operacion of movimientos de fondos (letra T); manual asientos are 103 (letra U). */
const MOVIMIENTO = 3;

type Row = {
  id?: unknown;
  fecha?: unknown;
  comprobante?: unknown;
  montototal?: unknown;
  memo?: unknown;
  eliminado?: unknown;
  archivado?: unknown;
};

async function list(args: string[]) {
  const { values } = parse("movimientos", args, {
    periodo: { type: "string" },
    pagina: { type: "string" },
    registros: { type: "string" },
    usuario: { type: "string" },
  });
  const periodo = oneOf("periodo", values.periodo, ["hoy", "ayer", "semana", "mes", "mes_anterior", "anio"]) ?? "mes";
  const pagina = positive("pagina", values.pagina, 1);
  const registros = positive("registros", values.registros, 50);
  // The API reads pagina as a 1-based row offset, not the page number the spec says (re-checked live in #77).
  const query = new URLSearchParams({ pagina: String((pagina - 1) * registros + 1), registros: String(registros) });

  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<{ items?: Row[] }>(`/movimiento/listado/${periodo}?${query}`, { token: jwtc, usuario });
  const items = Array.isArray(res?.items) ? res.items : [];
  const rows = items.filter((m) => m.eliminado !== true);
  const more = items.length === registros ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {};

  if (!rows.length) {
    return {
      movimientos: pagina > 1 ? `0 movimientos on page ${pagina} (${periodo})` : `0 movimientos in ${periodo}`,
      ...more,
    };
  }
  return {
    cuit: cuit.cuit,
    count: `${rows.length} movimientos in ${periodo}, page ${pagina}`,
    movimientos: rows.map((m) => ({
      id: str(m.id),
      fecha: str(m.fecha).slice(0, 10),
      comprobante: str(m.comprobante),
      total: cents(num(m.montototal)),
      memo: str(m.memo),
      ...(m.archivado === true ? { archivado: true } : {}),
    })),
    ...more,
  };
}

const notFound = (id: string) =>
  new AxiError(`movimiento ${id} not found for the active CUIT`, "NOT_FOUND", [
    "Run `sosc-axi movimientos` to list ids",
  ]);

async function view(args: string[]) {
  const { values, positionals } = parse(
    "movimientos view",
    args,
    { body: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("movimientos", "view", positionals[0]);
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  let res: Detalle;
  try {
    res = (await api<Detalle>(`/movimiento/detalle/${id}`, { token: jwtc, usuario })) ?? {};
  } catch (error) {
    // Unknown ids answer "Imposible cargar detalles del movimiento".
    if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
      throw notFound(id);
    }
    throw error;
  }
  const c = res.cabecera ?? {};
  // The detalle also answers for asientos, ventas and the like: only idtipo_operacion tells them apart.
  if (num(c.idtipo_operacion) !== MOVIMIENTO) throw notFound(id);
  if (values.body) {
    // Raw JSON, not the usual TOON, so it can be saved, edited and passed to --file.
    process.stdout.write(`${JSON.stringify(asientoBody(res), null, 2)}\n`);
    return "";
  }
  return {
    id: str(c.id) || id,
    fecha: str(c.fecha).slice(0, 10),
    comprobante: numero("", c.letra, c.puntoventa, c.numero),
    centrocosto: str(c.centrocosto),
    ...(str(c.memo) ? { memo: str(c.memo) } : {}),
    imputaciones: (res.imputaciones ?? []).map((i) => ({
      cuenta: str(i.cuenta),
      debe: cents(num(i.montodebe)),
      haber: cents(num(i.montohaber)),
    })),
  };
}

function readMovimiento(file: string | undefined, example: string) {
  const body = readBody(file, "movimiento", example);
  const errors = asientoProblems(body);
  if (errors.length) throw new AxiError(`invalid movimiento: ${errors.join("; ")}`, "VALIDATION_ERROR");
  return body;
}

/**
 * update, delete and archive only touch movimientos. Reads /asiento/detalle, not /movimiento/detalle: same
 * cabecera plus the fechabaja DELETE sets. Returns whether it is already deleted.
 */
async function movimiento(id: string, token: string, usuario: string) {
  const c = (await asientoDetalle(id, "movimientos", token, usuario)).cabecera ?? {};
  if (num(c.idtipo_operacion) !== MOVIMIENTO) throw notFound(id);
  return Boolean(str(c.fechabaja));
}

async function create(args: string[]) {
  const { values } = parse("movimientos create", args, {
    file: { type: "string" },
    "dry-run": { type: "boolean" },
    usuario: { type: "string" },
  });
  const body = readMovimiento(values.file, "sosc-axi movimientos create --file movimiento.json --dry-run");
  if (values["dry-run"]) return { request: "PUT /movimiento (dry run, nothing sent)", body };
  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const { id } = await createComprobante({
    path: "/movimiento",
    noun: "movimiento",
    body,
    idKeys: ["id"],
    // Same account and CUIT as the create, or the check reads other books and a retry books it twice.
    check:
      `Before retrying, check it was not created in CUIT ${cuit.cuit} dated ${String(body.fecha)}: \`sosc-axi movimientos --periodo <periodo covering that date>` +
      `${values.usuario ? ` --usuario ${values.usuario}` : ""}\` with that CUIT active, or that CUIT's web Movimiento de fondos screen if no --periodo covers it. An empty listing alone does not prove it was not created: the server can finish a lost write late`,
    uniqueid: false,
    token: jwtc,
    usuario,
  });
  return { movimiento: `created ${id}`, help: [`Run \`sosc-axi movimientos view ${id}\` to check it`] };
}

async function update(args: string[]) {
  const { values, positionals } = parse(
    "movimientos update",
    args,
    { file: { type: "string" }, "dry-run": { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("movimientos", "update", positionals[0]);
  const body = readMovimiento(values.file, `sosc-axi movimientos update ${id} --file movimiento.json --dry-run`);
  if (values["dry-run"]) return { request: `PUT /movimiento/${id} (dry run, nothing sent)`, body };
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await movimiento(id, jwtc, usuario)) {
    throw new AxiError(`movimiento ${id} is deleted`, "VALIDATION_ERROR", [
      "Create a new one: `sosc-axi movimientos create --file movimiento.json`",
    ]);
  }
  await writeComprobante(`/movimiento/${id}`, { method: "PUT", token: jwtc, usuario, body });
  return { movimiento: `updated ${id}`, help: [`Run \`sosc-axi movimientos view ${id}\` to check it`] };
}

async function remove(args: string[]) {
  const { values, positionals } = parse(
    "movimientos delete",
    args,
    { yes: { type: "boolean" }, usuario: { type: "string" } },
    1,
  );
  const id = comprobanteId("movimientos", "delete", positionals[0]);
  if (!values.yes) {
    throw new AxiError(`deleting movimiento ${id} needs --yes`, "VALIDATION_ERROR", [
      `Run \`sosc-axi movimientos view ${id}\` to check it is the right one`,
      `sosc-axi movimientos delete ${id} --yes`,
    ]);
  }
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  if (await movimiento(id, jwtc, usuario)) return { movimiento: `${id} already deleted (no-op)` };
  await writeComprobante(`/movimiento/${id}`, { method: "DELETE", token: jwtc, usuario });
  return { movimiento: `deleted ${id}` };
}

async function archive(args: string[]) {
  const { values, positionals } = parse("movimientos archive", args, { usuario: { type: "string" } }, 1);
  const id = comprobanteId("movimientos", "archive", positionals[0]);
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  // ponytail: no (no-op) for an already archived one: only the listing carries archivado, not the detalle.
  await movimiento(id, jwtc, usuario);
  const res = await api<{ archivado?: unknown }>(`/movimiento/archivar/${id}`, { method: "PUT", token: jwtc, usuario });
  if (res?.archivado !== true) throw notFound(id);
  return { movimiento: `archived ${id}` };
}

const SUBCOMMANDS = new Map<string, (args: string[]) => ReturnType<Command["run"]>>(
  Object.entries({ view, create, update, delete: remove, archive }),
);

export const movimientos: Command = {
  name: "movimientos",
  summary:
    "List movimientos de fondos (cash and bank moves) of the active CUIT; view, create, update, delete and archive manage them",
  help,
  module: "Movimientos",
  run: (args) => SUBCOMMANDS.get(args[0]!)?.(args.slice(1)) ?? list(args),
};
