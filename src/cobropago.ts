import { AxiError } from "axi-sdk-js";
import { api } from "./api.ts";
import { parse } from "./args.ts";
import { activeCuit } from "./auth.ts";
import {
  amount,
  asientoDetalle,
  cents,
  checkTipo,
  comprobanteId,
  createComprobante,
  type Detalle,
  detalle,
  isObject,
  listado,
  nonFinite,
  num,
  readBody,
  scalar,
  str,
  writeComprobante,
} from "./comprobantes.ts";
import { loadStore } from "./store.ts";

/** Cobros and pagos take the same PUT body and differ only in path, party and idtipo_operacion. */
const KINDS = {
  cobros: { noun: "cobro", path: "/cobro", listado: "/cobro/listado", party: "cliente", op: 12, side: "montodebe" },
  pagos: { noun: "pago", path: "/pago", listado: "/pago/listado", party: "proveedor", op: 14, side: "montohaber" },
} as const;

type Kind = keyof typeof KINDS;

export const writeHelp = (command: Kind) => {
  const { noun, party } = KINDS[command];
  const document = command === "cobros" ? "venta" : "compra";
  return `       sosc-axi ${command} view <id> [--body] [--usuario <email>]
       sosc-axi ${command} create --file <${noun}.json | -> [--dry-run] [--usuario <email>]
       sosc-axi ${command} update <id> --file <${noun}.json | -> [--dry-run] [--usuario <email>]
       sosc-axi ${command} delete <id> --yes [--usuario <email>]
flags:
  --periodo     hoy, ayer, semana, mes (default), mes_anterior
                semana and mes include future records, with no upper date limit
  --desde/--hasta AAAA-MM-DD date range, instead of --periodo
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
  --body        print the ${noun} as JSON, the shape create and update take
  --file        JSON body of the ${noun} (PUT /${noun} in the API docs), - reads stdin
  --yes         confirm the delete
  --dry-run     validate and print the request without sending it
\`view <id> --body > ${noun}.json\` exports JSON for \`update\` or \`create\` (check numero before creating a copy).
\`update\` preserves fecha, numero, ${party}, centro de costo, memo and moneda when omitted.
Both create and update require a non-empty imputaciones list. On update, send the full list: it replaces all previous rows.
The raw API clears those rows if the list is omitted; the CLI rejects that request.
\`delete\` marks it deleted: the listing leaves it out, \`view\` still shows it with the date.
The API refuses dates on or before fechacorte_gestion (see /cuit/parametros), or if the CUIT
requires owner or EXTRAFULL access to delete and the user has neither.
JSON fields:
  fecha (AAAA-MM-DD; defaults to today on create), numero (document number), memo, uniqueid (caller-supplied operation ID)
  idclipro (${party} id from \`sosc-axi clientes\`), idprovinciaiibb (\`sosc-axi provincias\`)
  idcuenta (main caja or banco cuenta; defaults to company settings), idcentrocosto (company default on create)
  imputaciones[] (one per fondo: fv amount, optional cuid account ID; defaults to idcuenta)
  idcomprobante (create only): internal ID of an active ${document} for the same ${party}; invalid links return -14.
`;
};

/** The /cobro or /pago detalle as the PUT body: imputaciones are the fondo rows, booked on debe for cobros, haber for pagos. */
const toBody = (res: Detalle, side: "montodebe" | "montohaber") => {
  const c = res.cabecera ?? {};
  const id = (v: unknown) => (v != null ? Number(v) : undefined);
  return {
    fecha: c.fecha != null ? str(c.fecha).slice(0, 10) : undefined,
    numero: c.numero != null ? Number(c.numero) : undefined,
    idclipro: id(c.idclipro),
    idcuenta: id(c.idcuenta),
    idcentrocosto: id(c.idcentrocosto),
    idprovinciaiibb: id(c.idprovinciaiibb),
    memo: c.memo ?? undefined,
    imputaciones: (res.imputaciones ?? []).map((i) => ({
      fv: cents(num(i[side])),
      cuid: id(i.idcuenta),
    })),
  };
};

export function problems(v: Record<string, unknown>) {
  const out: string[] = [];
  if (v.fecha !== undefined && (typeof v.fecha !== "string" || new Date(v.fecha).toJSON()?.slice(0, 10) !== v.fecha)) {
    out.push("fecha must be AAAA-MM-DD");
  }
  for (const k of ["idclipro", "idcuenta", "idcentrocosto", "idprovinciaiibb", "idcomprobante"]) {
    if (v[k] != null && !/^\d+$/.test(scalar(v[k]))) out.push(`${k} must be a numeric id`);
  }
  if (v.numero != null && !Number.isInteger(v.numero)) out.push("numero must be an integer");
  for (const k of ["memo", "uniqueid"]) {
    if (v[k] != null && typeof v[k] !== "string") out.push(`${k} must be a string`);
  }
  // Live PUT probes confirmed that neither endpoint persists referencia (issue #77).
  if ("referencia" in v) out.push("referencia is not supported; use memo instead");
  const rows = v.imputaciones;
  if (!Array.isArray(rows) || !rows.length) out.push("imputaciones must be a non-empty array");
  else {
    rows.forEach((m, i) => {
      if (!isObject(m)) {
        out.push(`imputaciones[${i}] must be an object`);
        return;
      }
      if (m.cuid != null && !/^\d+$/.test(scalar(m.cuid))) {
        out.push(`imputaciones[${i}].cuid must be a cuenta id (sosc-axi cuentas)`);
      }
      const fv = amount(m.fv);
      if (!(fv > 0)) out.push(`imputaciones[${i}].fv must be a positive amount`);
      else if (cents(fv) !== fv) out.push(`imputaciones[${i}].fv must have at most 2 decimals`);
    });
  }
  const huge = nonFinite(v);
  if (huge.length) out.push(`numbers out of range: ${huge.join(", ")}`);
  return out;
}

export function cobropago(command: Kind) {
  const { noun, path, party, op, side, listado: base } = KINDS[command];

  const read = (file: string | undefined, example: string, updating = false) => {
    const body = readBody(file, noun, example);
    const errors = problems(body);
    if (updating && "idcomprobante" in body) errors.push("idcomprobante is only supported on create");
    if (errors.length) throw new AxiError(`invalid ${noun}: ${errors.join("; ")}`, "VALIDATION_ERROR");
    return body;
  };

  const guard = (id: string, token: string, usuario: string) => checkTipo({ id, command, noun, op }, token, usuario);

  async function view(args: string[]) {
    if (!args.includes("--body")) {
      const out = await detalle({ command, party, base: path, args });
      // The detalle leaves out fechabaja (set by DELETE); the asiento detalle has it.
      const { values } = parse(`${command} view`, args, { usuario: { type: "string" } }, 1);
      const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
      const baja = str((await asientoDetalle(out.id, command, jwtc, usuario)).cabecera?.fechabaja);
      return baja ? { ...out, deleted: baja.slice(0, 10) } : out;
    }
    const { values, positionals } = parse(
      `${command} view`,
      args,
      { body: { type: "boolean" }, usuario: { type: "string" } },
      1,
    );
    const id = comprobanteId(command, "view", positionals[0]);
    const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
    // Unknown ids answer "Imposible cargar" like the asiento detalle.
    let res: Detalle;
    try {
      res = (await api<Detalle>(`${path}/detalle/${id}`, { token: jwtc, usuario })) ?? {};
    } catch (error) {
      if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
        throw new AxiError(`${noun} ${id} not found for the active CUIT`, "NOT_FOUND", [
          `Run \`sosc-axi ${command}\` to list ids`,
        ]);
      }
      throw error;
    }
    // Raw JSON, not the usual TOON, so it can be saved, edited and passed to --file.
    process.stdout.write(`${JSON.stringify(toBody(res, side), null, 2)}\n`);
    return "";
  }

  async function create(args: string[]) {
    const { values } = parse(`${command} create`, args, {
      file: { type: "string" },
      "dry-run": { type: "boolean" },
      usuario: { type: "string" },
    });
    const body = read(values.file, `sosc-axi ${command} create --file ${noun}.json --dry-run`);
    if (values["dry-run"]) return { request: `PUT ${path} (dry run, nothing sent)`, body };
    const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
    const { id } = await createComprobante({
      path,
      noun,
      body,
      idKeys: ["id"],
      check: `Run \`sosc-axi ${command}\` with the --periodo of its fecha to check`,
      token: jwtc,
      usuario,
    });
    return { [noun]: `created ${id}`, help: [`Run \`sosc-axi ${command} view ${id}\` to check it`] };
  }

  async function update(args: string[]) {
    const { values, positionals } = parse(
      `${command} update`,
      args,
      { file: { type: "string" }, "dry-run": { type: "boolean" }, usuario: { type: "string" } },
      1,
    );
    const id = comprobanteId(command, "update", positionals[0]);
    const body = read(values.file, `sosc-axi ${command} update ${id} --file ${noun}.json --dry-run`, true);
    if (values["dry-run"]) return { request: `PUT ${path}/${id} (dry run, nothing sent)`, body };
    const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
    if (await guard(id, jwtc, usuario)) {
      throw new AxiError(`${noun} ${id} is deleted`, "VALIDATION_ERROR", [
        `Create a new one: \`sosc-axi ${command} create --file ${noun}.json\``,
      ]);
    }
    await writeComprobante(`${path}/${id}`, { method: "PUT", token: jwtc, usuario, body });
    return { [noun]: `updated ${id}`, help: [`Run \`sosc-axi ${command} view ${id}\` to check it`] };
  }

  async function remove(args: string[]) {
    const { values, positionals } = parse(
      `${command} delete`,
      args,
      { yes: { type: "boolean" }, usuario: { type: "string" } },
      1,
    );
    const id = comprobanteId(command, "delete", positionals[0]);
    if (!values.yes) {
      throw new AxiError(`deleting ${noun} ${id} needs --yes`, "VALIDATION_ERROR", [
        `Run \`sosc-axi ${command} view ${id}\` to check it is the right one`,
        `sosc-axi ${command} delete ${id} --yes`,
      ]);
    }
    const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
    if (await guard(id, jwtc, usuario)) return { [noun]: `${id} already deleted (no-op)` };
    await writeComprobante(`${path}/${id}`, { method: "DELETE", token: jwtc, usuario });
    return { [noun]: `deleted ${id}` };
  }

  const subcommands = new Map(Object.entries({ view, create, update, delete: remove }));
  return (args: string[]) =>
    subcommands.get(args[0]!)?.(args.slice(1)) ??
    // entre_fechas requires both dates; live calls without them failed.
    listado({ command, party, args, cae: false, path: (periodo) => `${base}/${periodo}` });
}
