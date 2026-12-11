import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import { api } from "./api.ts";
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
  /** DELETE is soft: deleted rows stay in the listing with eliminado true. */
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
  /** false: no --desde/--hasta (cobro, pago and recibo reject entre_fechas). */
  range?: false;
  /** false: no cae column (cobros, pagos and recibos never carry one). */
  cae?: false;
  flags?: Record<string, { type: "string" }>;
  path: (periodo: string, values: Record<string, string | undefined>) => string;
  /** POST search behind --numero, --puntoventa, --tipo and --cliente/--proveedor; same rows as the listing. */
  consulta?: { path: string; tipos: string[] };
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
  const filtered = Object.keys(filters).some((k) => v[k] !== undefined);
  const clash = filtered && ["periodo", ...Object.keys(opts.flags ?? {})].find((k) => v[k] !== undefined);
  if (clash) {
    throw new AxiError(
      `--${clash} can't be combined with --numero, --puntoventa, --tipo or --${party}`,
      "VALIDATION_ERROR",
      ["Use --desde/--hasta for the dates"],
    );
  }
  const range = v.desde !== undefined || v.hasta !== undefined;
  if (range && v.periodo !== undefined) {
    throw new AxiError("use --periodo or --desde/--hasta, not both", "VALIDATION_ERROR");
  }
  if (range && (v.desde === undefined || v.hasta === undefined)) {
    throw new AxiError("--desde and --hasta go together", "VALIDATION_ERROR", [
      `sosc-axi ${command} --desde 2026-01-01 --hasta 2026-01-31`,
    ]);
  }
  const periodo = range ? "entre_fechas" : (oneOf("periodo", v.periodo, PERIODOS) ?? "mes");
  const pagina = positive("pagina", v.pagina, 1);
  const registros = positive("registros", v.registros, 50);
  let [from, to] = range ? [date("desde", v.desde!), date("hasta", v.hasta!)] : [];
  if (filtered && !range) {
    // consulta requires dates: default to this month, like --periodo mes. sv-SE formats the local date as AAAA-MM-DD.
    to = new Date().toLocaleDateString("sv-SE");
    from = `${to.slice(0, 8)}01`;
  }

  // The API reads pagina as a 1-based row offset, not a page number.
  const query = new URLSearchParams({ pagina: String((pagina - 1) * registros + 1), registros: String(registros) });
  if (range && !filtered) {
    query.set("fecha_desde", from!);
    // The listing excludes fecha_hasta itself (the consulta includes it), so send the next day.
    query.set("fecha_hasta", nextDay(to!));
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
        ...(v[party] !== undefined ? { idclipro: ids(party, v[party]) } : {}),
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
  const rows = items.filter((c) => c.eliminado !== true);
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
 * without anio and mes; mes 00 is the whole calendar year anio, so no --mes means the whole ejercicio.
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
  base: "/venta" | "/compra" | "/pago";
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
export const isPositive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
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

/**
 * `PUT {path}` without an id creates. No response schema is published, so the new id is read from `idKeys`.
 * Errors suggest retrying with the body's uniqueid, which the API uses to avoid creating twice.
 */
export async function createComprobante(opts: {
  path: string;
  noun: string;
  body: Record<string, unknown>;
  idKeys: string[];
  /** Suggestion for checking whether it was created after all. */
  check: string;
  token: string;
  usuario: string;
}) {
  const { path, noun, body } = opts;
  const retry =
    typeof body.uniqueid === "string"
      ? [`Retry with "uniqueid": "${body.uniqueid}" in the JSON so the ${noun} is not created twice`]
      : [];
  let res: Record<string, unknown>;
  try {
    res =
      (await api<Record<string, unknown>>(path, { method: "PUT", token: opts.token, body, usuario: opts.usuario })) ??
      {};
  } catch (error) {
    const e = error as AxiError;
    throw new AxiError(e.message, e.code, [...(e.suggestions ?? []), ...retry]);
  }
  const id = opts.idKeys.map((k) => scalar(res[k])).find((v) => /^\d+$/.test(v));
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
 * idtipo_operacion and the fechabaja that DELETE sets, which the other detalles leave out.
 */
export async function asientoDetalle(
  id: string,
  command: "asientos" | "cobros" | "pagos",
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
