import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import { api, type RequestOptions } from "./api.ts";
import { parse } from "./args.ts";
import { activeCuit } from "./auth.ts";
import { loadStore } from "./store.ts";

const PERIODOS = ["hoy", "ayer", "semana", "mes", "mes_anterior"];

const LISTADO_FLAGS = {
  periodo: { type: "string" },
  desde: { type: "string" },
  hasta: { type: "string" },
  pagina: { type: "string" },
  registros: { type: "string" },
  usuario: { type: "string" },
} as const;

type Comprobante = {
  id?: unknown;
  fecha?: unknown;
  factura?: unknown;
  montototal?: unknown;
  cae?: unknown;
  /** Listings without server-side deletion filtering can return soft-deleted rows. */
  eliminado?: unknown;
  clipro?: { cuit?: unknown; clipro?: unknown };
  /** cobro, pago and recibo listings name the counterparty here instead of clipro. */
  cliente?: { cuit?: unknown; clipro?: unknown };
};

type ListCommand = "ventas" | "compras" | "cobros" | "pagos" | "recibos";

export function oneOf(flag: string, value: string | undefined, allowed: string[]): string | undefined {
  if (value !== undefined && !allowed.includes(value)) {
    throw new AxiError(`--${flag} must be one of ${allowed.join(", ")}`, "VALIDATION_ERROR");
  }
  return value;
}

export const positive = (flag: string, value: string | undefined, fallback: number) => {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new AxiError(`--${flag} must be a positive integer`, "VALIDATION_ERROR");
  return Number(value);
};

export const date = (flag: string, value: string) => {
  if (new Date(value).toJSON()?.slice(0, 10) !== value) {
    throw new AxiError(`--${flag} must be AAAA-MM-DD`, "VALIDATION_ERROR");
  }
  return value;
};

export const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toJSON().slice(0, 10);

/** The inclusive --desde/--hasta pair, in the user's dates, before any endpoint-specific adjustment. */
export function dateRange(
  values: Partial<Record<"desde" | "hasta" | "periodo" | "ejercicio", string>>,
  exclusive: "periodo" | "ejercicio",
  invocation: string,
) {
  const { desde, hasta } = values;
  if (desde === undefined && hasta === undefined) return;
  if (values[exclusive] !== undefined) {
    throw new AxiError(`use --${exclusive} or --desde/--hasta, not both`, "VALIDATION_ERROR");
  }
  if (desde === undefined || hasta === undefined) {
    throw new AxiError("--desde and --hasta go together", "VALIDATION_ERROR", [
      `sosc-axi ${invocation} --desde 2026-01-01 --hasta 2026-01-31`,
    ]);
  }
  return { from: date("desde", desde), to: date("hasta", hasta) };
}

const STRING = { type: "string" } as const;

/** Comma-separated positive integers: --puntoventa 5,6, --cliente 582660. */
const ids = (flag: string, value: string) => value.split(",").map((x) => positive(flag, x, 0));

/** --numero 102 or 100-110 as numero_desde/numero_hasta. */
function numeros(value: string | undefined) {
  if (value === undefined) return {};
  const m = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(value);
  if (!m) throw new AxiError("--numero must be <n> or <desde>-<hasta>", "VALIDATION_ERROR");
  return { numero_desde: Number(m[1]), numero_hasta: Number(m[2] ?? m[1]) };
}

/**
 * GET listing shared by ventas, compras, cobros, pagos and recibos: `{base}/{periodo}{suffix}` with paging
 * and an optional date range. All return `{items: [...]}` without a total, so a full page hints the next one.
 */
export async function listado(opts: {
  command: ListCommand;
  /** Column naming the counterparty: cliente for ventas, proveedor for compras. */
  party: "cliente" | "proveedor";
  args: string[];
  /** false: no --desde/--hasta (recibo rejects entre_fechas). */
  range?: false;
  /** false: no cae column (cobros, pagos and recibos never carry one). */
  cae?: false;
  flags?: Record<string, { type: "string" }>;
  path: (periodo: string, values: Record<string, string | undefined>) => string;
  /** POST search behind --numero, --puntoventa, --tipo and --cliente/--proveedor; same rows as the listing. */
  consulta?: { path: string; tipos: string[]; singlePartyInListing?: true };
}) {
  const { command, party } = opts;
  const { desde, hasta, ...noRange } = LISTADO_FLAGS;
  const filters = opts.consulta
    ? { numero: STRING, puntoventa: STRING, tipo: STRING, [party]: STRING }
    : ({} as Record<string, typeof STRING>);
  const { values } = parse(command, opts.args, {
    ...(opts.range === false ? noRange : LISTADO_FLAGS),
    ...opts.flags,
    ...filters,
  });
  const v = values as Record<string, string | undefined>;
  const partyIds = v[party];
  // Only the compras GET listing accepts idclipro, and only for a single proveedor.
  const listingParty = opts.consulta?.singlePartyInListing && !partyIds?.includes(",") ? partyIds : undefined;
  const filtered =
    opts.consulta !== undefined &&
    (v.numero !== undefined ||
      v.puntoventa !== undefined ||
      v.tipo !== undefined ||
      (partyIds !== undefined && listingParty === undefined));
  const clash = filtered && ["periodo", ...Object.keys(opts.flags ?? {})].find((k) => v[k] !== undefined);
  if (clash) {
    throw new AxiError(
      `--${clash} can't be combined with --numero, --puntoventa, --tipo or ${opts.consulta?.singlePartyInListing ? "multiple " : ""}--${party}`,
      "VALIDATION_ERROR",
      ["Use --desde/--hasta for the dates"],
    );
  }
  const range = dateRange(v, "periodo", command);
  const periodo = range ? "entre_fechas" : (oneOf("periodo", v.periodo, PERIODOS) ?? "mes");
  const pagina = positive("pagina", v.pagina, 1);
  const registros = positive("registros", v.registros, 50);
  let from = range?.from;
  let to = range?.to;
  if (filtered && !range) {
    // consulta requires dates: default to this month, like --periodo mes. sv-SE formats the local date as AAAA-MM-DD.
    to = new Date().toLocaleDateString("sv-SE");
    from = `${to.slice(0, 8)}01`;
  }

  // The API reads pagina as a 1-based row offset, not the page number the spec says (re-checked live in #77).
  const query = new URLSearchParams({ pagina: String((pagina - 1) * registros + 1), registros: String(registros) });
  // Only venta and compra GET listings support anuladas; the offset applies after filtering (#77).
  const excludesDeleted = !filtered && (command === "ventas" || command === "compras");
  if (excludesDeleted) query.set("anuladas", "1");
  if (range && !filtered) {
    query.set("fecha_desde", range.from);
    // The listing excludes fecha_hasta itself (the consulta includes it), so send the next day.
    query.set("fecha_hasta", nextDay(range.to));
  }
  if (!filtered && listingParty !== undefined) {
    positive(party, listingParty, 0);
    query.set("idclipro", listingParty);
  }
  const body = filtered
    ? {
        fecha_desde: from,
        fecha_hasta: to,
        ...numeros(v.numero),
        ...(v.puntoventa !== undefined ? { sucursal: ids("puntoventa", v.puntoventa) } : {}),
        ...(v.tipo !== undefined
          ? { tipo_factura: v.tipo.split(",").map((t) => oneOf("tipo", t, opts.consulta!.tipos)) }
          : {}),
        ...(partyIds !== undefined ? { idclipro: ids(party, partyIds) } : {}),
      }
    : undefined;

  const path = `${filtered ? opts.consulta!.path : opts.path(periodo, v)}?${query}`;
  const store = loadStore();
  const [usuario, cuit, jwtc] = await activeCuit(store, v.usuario);
  const res = await api<{ items?: Comprobante[] }>(path, {
    token: jwtc,
    usuario,
    ...(body ? { method: "POST", body } : {}),
  });
  const items = Array.isArray(res?.items) ? res.items : [];
  const rows = excludesDeleted ? items : items.filter((c) => c.eliminado !== true);
  const more = items.length === registros ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {};
  const when = from ? `${from} to ${to}` : periodo;

  if (!rows.length) {
    return {
      [command]: pagina > 1 ? `0 ${command} on page ${pagina} (${when})` : `0 ${command} in ${when}`,
      ...more,
    };
  }
  return {
    cuit: cuit.cuit,
    count: `${rows.length} ${command} in ${when}, page ${pagina}`,
    [command]: rows.map((c) => {
      const p = c.clipro ?? c.cliente;
      return {
        id: String(c.id ?? ""),
        fecha: String(c.fecha ?? "").slice(0, 10),
        factura: String(c.factura ?? ""),
        [party]: String(p?.clipro ?? "").trim(),
        cuit: String(p?.cuit ?? ""),
        total: Number(c.montototal ?? 0),
        ...(opts.cae === false ? {} : { cae: String(c.cae ?? "") }),
      };
    }),
    ...more,
  };
}

export type Detalle = {
  cabecera?: Record<string, unknown>;
  imputaciones?: Record<string, unknown>[];
  productos?: Record<string, unknown>[];
};

export const str = (v: unknown) => (v == null ? "" : String(v).trim());
export const num = (v: unknown) => Number(v) || 0;
export const cents = (n: number) => Math.round(n * 100) / 100;

/** "FA-0005-00000102" from tipo (F/C/D), letra, punto de venta and número. */
export const numero = (tipo: unknown, letra: unknown, pv: unknown, nro: unknown) =>
  `${str(tipo)}${str(letra)}-${String(num(pv)).padStart(4, "0")}-${String(num(nro)).padStart(8, "0")}`;

export const PERIODO_FISCAL_FLAGS = {
  ejercicio: { type: "string" },
  anio: { type: "string" },
  mes: { type: "string" },
  usuario: { type: "string" },
} as const;

export const year = (flag: string, value: string) => {
  if (!/^\d{4}$/.test(value)) throw new AxiError(`--${flag} must be AAAA`, "VALIDATION_ERROR");
  return value;
};

/**
 * --ejercicio/--anio/--mes of libroiva and iva. The API ignores the ejercicio path segment and returns nothing
 * without anio and mes; mes 00 is the whole calendar year anio, so no --mes means the whole ejercicio. The spec
 * allows mes 1-12 only, but mes 00 sums the 12 months (re-checked live in #77).
 */
export function periodoFiscal(v: { ejercicio?: string; anio?: string; mes?: string }) {
  const ejercicio = year("ejercicio", v.ejercicio ?? String(new Date().getFullYear()));
  const anio = year("anio", v.anio ?? ejercicio);
  if (v.anio !== undefined && v.mes === undefined) throw new AxiError("--anio requires --mes", "VALIDATION_ERROR");
  if (v.mes !== undefined && !/^(0[1-9]|1[0-2])$/.test(v.mes)) {
    throw new AxiError("--mes must be MM (01-12)", "VALIDATION_ERROR");
  }
  const query = new URLSearchParams({ anio, mes: v.mes ?? "00" });
  return { ejercicio, query: String(query), when: v.mes ? `${anio}-${v.mes}` : anio };
}

/** The numeric id positional of `sosc-axi {command} {sub} <id>`. */
export function comprobanteId(command: string, sub: string, id: string | undefined) {
  if (!id || !/^\d+$/.test(id)) {
    throw new AxiError(`numeric ${command} id is required`, "VALIDATION_ERROR", [
      `sosc-axi ${command} ${sub} <id>`,
      `Run \`sosc-axi ${command}\` to list ids`,
    ]);
  }
  return id;
}

/** `{base}/detalle/{id}`: header, accounting lines (imputaciones) and products of one comprobante. */
export async function detalle(opts: {
  command: ListCommand;
  party: "cliente" | "proveedor";
  base: "/venta" | "/compra" | "/cobro" | "/pago";
  args: string[];
}) {
  const { command, party } = opts;
  const { values, positionals } = parse(`${command} view`, opts.args, { usuario: { type: "string" } }, 1);
  const id = comprobanteId(command, "view", positionals[0]);
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  let res: Detalle;
  try {
    res = await api<Detalle>(`${opts.base}/detalle/${id}`, { token: jwtc, usuario });
  } catch (error) {
    // The API answers unknown ids with "Imposible cargar detalles de la venta" (or "del cobro/pago").
    if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
      throw new AxiError(`${command} ${id} not found for the active CUIT`, "NOT_FOUND", [
        `Run \`sosc-axi ${command}\` to list ids`,
      ]);
    }
    throw error;
  }

  const c = res?.cabecera ?? {};
  const imputaciones = (res?.imputaciones ?? []).map((i) => ({
    cuenta: str(i.cuenta),
    concepto: str(i.identificador),
    alicuota: num(i.alicuota),
    // Raw sides: the API sometimes books one line on both (debe X, haber -X), so no netting here.
    debe: cents(num(i.montodebe)),
    haber: cents(num(i.montohaber)),
    iva_debe: cents(num(i.iva_debe)),
    iva_haber: cents(num(i.iva_haber)),
  }));
  const productos = (res?.productos ?? []).map((p) => ({
    codigo: str(p.codigo),
    producto: str(p.producto),
    cantidad: num(p.cantidad),
    unitario: num(p.unitario),
    alicuota: num(p.alicuota),
  }));
  return {
    id: str(c.id) || id,
    fecha: str(c.fecha).slice(0, 10),
    factura: numero(c.fcncnd, c.letra, c.puntoventa, c.numero),
    [party]: str(c.clipro),
    cuit: str(c.cuit),
    cae: str(c.cae),
    cuenta: str(c.cuenta),
    centrocosto: str(c.centrocosto),
    ...(str(c.memo) ? { memo: str(c.memo) } : {}),
    imputaciones,
    ...(productos.length ? { productos } : {}),
  };
}

// Write plumbing shared by the create subcommands (PUT /{venta,compra,cobro,pago,asiento}).

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const isPositive = (v: unknown) => Number.isFinite(v) && (v as number) > 0;
export const scalar = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** AFIP CUIT: 11 digits, the last a mod 11 check digit (11 maps to 0, 10 to 9). */
export function validCuit(v: unknown) {
  const d = scalar(v);
  if (!/^\d{11}$/.test(d)) return false;
  const sum = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((s, w, i) => s + w * Number(d[i]), 0);
  const check = 11 - (sum % 11);
  return (check === 11 ? 0 : check === 10 ? 9 : check) === Number(d[10]);
}

/** Paths of numbers JSON.parse could not represent (1e400 is Infinity, which JSON.stringify sends as null). */
export const nonFinite = (v: unknown, path = ""): string[] => {
  if (typeof v === "number") return Number.isFinite(v) ? [] : [path];
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) =>
    nonFinite(x, Array.isArray(v) ? `${path}[${k}]` : path ? `${path}.${k}` : k),
  );
};

/** One JSON object from `--file` (`-` reads stdin). */
export function readBody(file: string | undefined, noun: string, example: string): Record<string, unknown> {
  if (file === undefined) throw new AxiError("--file is required", "VALIDATION_ERROR", [example]);
  let text: string;
  try {
    text = readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (error) {
    throw new AxiError(`cannot read ${file} (${(error as Error).message})`, "VALIDATION_ERROR");
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AxiError(`${file} is not valid JSON`, "VALIDATION_ERROR");
  }
  if (!isObject(body)) throw new AxiError(`${file} must hold a JSON object (one ${noun})`, "VALIDATION_ERROR");
  return body;
}

const REJECTIONS: Record<string, string> = {
  "-1": "uniqueid already exists",
  "-4": "duplicate tipo, letra, punto de venta and número",
  "-14": "idcomprobante is invalid",
};

const positiveId = (v: unknown) => /^[1-9]\d*$/.test(scalar(v));
const negativeId = (res: unknown): res is Record<string, unknown> =>
  isObject(res) && Number.isInteger(res.id) && (res.id as number) < 0;

/** Writes answer HTTP 200 with a negative `id` (ResultadoId) when rejected: throw a definite API_ERROR, no retry hint. */
function rejectNegativeId(res: unknown, what: string) {
  if (!negativeId(res)) return;
  const id = scalar(res.id);
  throw new AxiError(`${what} rejected by the API (id ${id}): ${REJECTIONS[id] ?? "unknown reason"}`, "API_ERROR");
}

/** `PUT`/`DELETE {path}/{id}`: succeeds only when the API answers a positive `id` (ResultadoId). */
export async function writeComprobante(path: string, opts: RequestOptions) {
  const what = `${opts.method} ${path}`;
  const res = await api(path, { ...opts, accept: negativeId });
  rejectNegativeId(res, what);
  if (!positiveId(isObject(res) ? res.id : undefined)) {
    throw new AxiError(`${what} answered without an id: it may or may not have gone through`, "API_ERROR", [
      "Check it in the same CUIT before retrying",
    ]);
  }
}

/**
 * `PUT {path}` without an id creates. No response schema is published, so the new id is read from `idKeys`.
 * Errors suggest retrying with the body's uniqueid, which the API uses to avoid creating twice; with
 * `uniqueid: false` (no such dedupe) they suggest only `check`, never a plain retry, unless the API refused the login.
 */
export async function createComprobante(opts: {
  path: string;
  noun: string;
  body: Record<string, unknown>;
  idKeys: string[];
  /** Suggestion for checking whether it was created after all. */
  check: string;
  uniqueid?: false;
  token: string;
  usuario: string;
}) {
  const { path, noun, body } = opts;
  const retry =
    opts.uniqueid !== false && typeof body.uniqueid === "string"
      ? [`Retry with "uniqueid": "${body.uniqueid}" in the JSON so the ${noun} is not created twice`]
      : [];
  let res: Record<string, unknown>;
  try {
    res =
      (await api<Record<string, unknown>>(path, {
        method: "PUT",
        token: opts.token,
        body,
        usuario: opts.usuario,
        accept: negativeId,
      })) ?? {};
  } catch (error) {
    const e = error as AxiError;
    // Without a uniqueid dedupe a blind retry can book it twice, so the check replaces api()'s "retry" hints.
    const ambiguous = opts.uniqueid === false && e.code !== "AUTH_REQUIRED";
    throw new AxiError(e.message, e.code, ambiguous ? [opts.check] : [...e.suggestions, ...retry]);
  }
  rejectNegativeId(res, `PUT ${path}`);
  const id = opts.idKeys.map((k) => scalar(res[k])).find(positiveId);
  if (!id) {
    throw new AxiError(
      `PUT ${path} answered without a ${noun} id: the ${noun} may or may not have been created`,
      "API_ERROR",
      [opts.check, ...retry],
    );
  }
  return { id, res };
}

/** Amounts as the API examples send them ("100.00") or as plain numbers; NaN otherwise. */
export const amount = (v: unknown) =>
  typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : Number.NaN;

/**
 * `/asiento/detalle/{id}` answers for any comprobante id (every comprobante is an asiento), with the
 * idtipo_operacion and the fechabaja that DELETE sets, which the other detalles leave out. The spec says it
 * errors for other types; it does not (re-checked live in #77 on ventas, compras, cobros and pagos).
 */
export async function asientoDetalle(
  id: string,
  command: "asientos" | "compras" | "cobros" | "pagos" | "movimientos",
  token: string,
  usuario: string,
): Promise<Detalle> {
  try {
    return (await api<Detalle>(`/asiento/detalle/${id}`, { token, usuario })) ?? {};
  } catch (error) {
    // Unknown ids answer "Imposible cargar detalles del asiento".
    if ((error as AxiError).code === "API_ERROR" && /imposible cargar/i.test((error as Error).message)) {
      throw new AxiError(`${command.slice(0, -1)} ${id} not found for the active CUIT`, "NOT_FOUND", [
        `Run \`sosc-axi ${command}\` to list ids`,
      ]);
    }
    throw error;
  }
}

/** An asiento or movimiento detalle as its PUT body: same data, other names (idcuenta is cuid, montodebe fd, montohaber fh). */
export const asientoBody = (res: Detalle) => {
  const c = res.cabecera ?? {};
  // The API stores sub-cent amounts (e.g. 14519999.9977) but create/update take 2 decimals: refuse rather than round.
  // ponytail: checks the parsed number; amounts above ~1e11 with sub-cent digits lose them in JSON.parse before this check, keep raw decimal tokens in api() if such amounts appear
  const lossy = (res.imputaciones ?? []).flatMap((i, n) =>
    [i.montodebe, i.montohaber]
      .map(num)
      .filter((m) => cents(m) !== m)
      .map((m) => `imputaciones[${n}] (${str(i.cuenta) || str(i.idcuenta)}) ${m}`),
  );
  if (lossy.length) {
    throw new AxiError(`amounts with more than 2 decimals: ${lossy.join("; ")}`, "VALIDATION_ERROR", [
      "This entry cannot round-trip through --file: rounding would change the stored amounts",
    ]);
  }
  return {
    fecha: str(c.fecha).slice(0, 10),
    memo: str(c.memo),
    ...(c.idcentrocosto != null ? { idcentrocosto: Number(c.idcentrocosto) } : {}),
    ...(c.idprovinciaiibb != null ? { idprovinciaiibb: Number(c.idprovinciaiibb) } : {}),
    imputaciones: (res.imputaciones ?? []).map((i) => ({
      cuid: i.idcuenta != null ? Number(i.idcuenta) : undefined,
      fd: cents(num(i.montodebe)),
      fh: cents(num(i.montohaber)),
      ...(str(i.memo) ? { memo: str(i.memo) } : {}),
    })),
  };
};

/** Validation of the PUT /asiento and PUT /movimiento bodies: balanced imputaciones, each on one side. */
export function asientoProblems(v: Record<string, unknown>) {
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
    if (m.memo != null && typeof m.memo !== "string") out.push(`imputaciones[${i}].memo must be a string`);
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

/**
 * update and delete check the id is a comprobante of the command (by idtipo_operacion) first.
 * Returns whether it is already deleted (DELETE only sets fechabaja).
 */
export async function checkTipo(
  opts: { id: string; command: "compras" | "cobros" | "pagos"; noun: string; op: number },
  token: string,
  usuario: string,
) {
  const { id, command, noun, op } = opts;
  const c = (await asientoDetalle(id, command, token, usuario)).cabecera ?? {};
  if (num(c.idtipo_operacion) !== op) {
    throw new AxiError(
      `${id} is not a ${noun} (idtipo_operacion ${str(c.idtipo_operacion) || "unknown"})`,
      "VALIDATION_ERROR",
      [`Run \`sosc-axi ${command}\` to list ids`],
    );
  }
  return Boolean(str(c.fechabaja));
}

/**
 * fcncnd is one letter (F factura, C nota de crédito, D nota de débito, R recibo): the API keeps only the
 * first one, so "NC" would be saved as "N". Only compras accept punto de venta 0.
 */
export const FACTURA = {
  venta: { fcncnd: ["F", "C", "D"], letras: ["A", "B", "C", "E", "M", "T", "Z", "O"] },
  compra: { fcncnd: ["F", "C", "D", "R"], letras: ["A", "B", "C", "E", "M", "O"] },
};
const ALICUOTAS = [0, 2.5, 5, 10.5, 21, 27];
const isDate = (v: unknown) => typeof v === "string" && new Date(v).toJSON()?.slice(0, 10) === v;

/** Validation of the PUT /venta and PUT /compra bodies. */
export function facturaProblems(v: Record<string, unknown>, kind: "venta" | "compra") {
  const compra = kind === "compra";
  const { fcncnd, letras } = FACTURA[kind];
  const out: string[] = [];
  if (!fcncnd.includes(v.fcncnd as string)) out.push(`fcncnd must be one of ${fcncnd.join(", ")}`);
  if (!letras.includes(v.letra as string)) out.push(`letra must be one of ${letras.join(", ")}`);
  if (!Number.isInteger(v.puntoventa) || !(isPositive(v.puntoventa) || (compra && v.puntoventa === 0))) {
    out.push(`puntoventa must be a ${compra ? "non-negative" : "positive"} integer`);
  }
  if (compra && !(Number.isInteger(v.numero) && isPositive(v.numero))) out.push("numero must be a positive integer");
  if (v.cuitclipro != null && !validCuit(v.cuitclipro)) out.push(`cuitclipro ${v.cuitclipro} is not a valid CUIT`);
  if (v.cuitclipro == null && v.idclipro == null) out.push("idclipro or cuitclipro is required");
  if (v.idclipro != null && !/^\d+$/.test(scalar(v.idclipro))) out.push("idclipro must be a numeric id");
  // The API fails on a compra without fechaiva ("Cannot read properties of undefined (reading 'split')").
  for (const k of compra ? ["fecha", "fechaiva"] : ["fecha"]) {
    if ((compra || v[k] != null) && !isDate(v[k])) out.push(`${k} must be AAAA-MM-DD`);
  }
  for (const k of ["idcuenta", "idcentrocosto", "idprovinciaiibb"]) {
    if (v[k] != null && !/^\d+$/.test(scalar(v[k]))) out.push(`${k} must be a numeric id`);
  }
  if (v.uniqueid !== undefined && !(typeof v.uniqueid === "string" && v.uniqueid && v.uniqueid === v.uniqueid.trim())) {
    out.push("uniqueid must be a non-empty string without surrounding spaces");
  }
  if (v.descuento != null && !(typeof v.descuento === "number" && Number.isFinite(v.descuento) && v.descuento >= 0)) {
    out.push("descuento must be a number >= 0");
  }
  const list = (key: string) => {
    const l = v[key] === undefined ? [] : v[key];
    if (!Array.isArray(l)) out.push(`${key} must be an array`);
    return Array.isArray(l) ? (l as unknown[]) : [];
  };
  const productos = list("productos");
  const imputaciones = list("imputaciones");
  if (!productos.length && !imputaciones.length) out.push("at least one producto or imputacion is required");
  productos.forEach((p, i) => {
    if (!isObject(p)) {
      out.push(`productos[${i}] must be an object`);
      return;
    }
    if (!isPositive(p.fc)) out.push(`productos[${i}].fc must be a positive number`);
    if (!isPositive(p.fu)) out.push(`productos[${i}].fu must be a positive number`);
    if (p.fa != null && !ALICUOTAS.includes(p.fa as number)) {
      out.push(`productos[${i}].fa must be one of ${ALICUOTAS.join(", ")}`);
    }
    if (compra && p.cuid != null && !/^\d+$/.test(scalar(p.cuid))) {
      out.push(`productos[${i}].cuid must be a cuenta id (sosc-axi cuentas)`);
    }
  });
  imputaciones.forEach((m, i) => {
    if (!isObject(m)) {
      out.push(`imputaciones[${i}] must be an object`);
      return;
    }
    const group = `imputaciones[${i}]`;
    // Venta needs nested rows to actually book the amounts (#77); its group cuid can default to idcuenta.
    if ((compra || m.cuid != null) && !/^\d+$/.test(scalar(m.cuid))) {
      out.push(`${group}.cuid must be a cuenta id (sosc-axi cuentas)`);
    }
    if (m.memo != null && typeof m.memo !== "string") out.push(`${group}.memo must be a string`);
    const at = `${group}.imputa`;
    const checkRow = (r: unknown, j?: number) => {
      const row = j === undefined ? at : `${at}[${j}]`;
      if (!isObject(r)) {
        out.push(`${row} must be an object`);
        return;
      }
      if (typeof r.i !== "string" || !r.i) out.push(`${row}.i must be a concepto (neto, nogravado, percepcioniva...)`);
      if (r.cuid != null && !/^\d+$/.test(scalar(r.cuid))) {
        out.push(`${row}.cuid must be a cuenta id (sosc-axi cuentas)`);
      }
      const a = compra ? amount(r.a) : r.a;
      if (r.a != null && (typeof a !== "number" || !ALICUOTAS.includes(a))) {
        out.push(`${row}.a must be one of ${ALICUOTAS.join(", ")}`);
      }
      if (compra) {
        // Compra rounding rows can be negative (the API books -0.02 percepciones).
        const fv = Math.abs(amount(typeof r.v === "string" ? r.v.replace(/^-/, "") : r.v));
        if (!isPositive(fv)) out.push(`${row}.v must be a non-zero amount`);
        else if (cents(fv) !== fv) out.push(`${row}.v must have at most 2 decimals`);
      } else if (!isPositive(r.v)) {
        out.push(`${row}.v must be a positive number`);
      }
    };
    if (Array.isArray(m.imputa) && m.imputa.length) m.imputa.forEach(checkRow);
    else if (isObject(m.imputa)) checkRow(m.imputa);
    else out.push(`${at} must be an object or a non-empty array`);
  });
  const huge = nonFinite(v);
  if (huge.length) out.push(`numbers out of range: ${huge.join(", ")}`);
  return out;
}
