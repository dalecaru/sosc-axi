import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { num, oneOf, positive, str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi clientes [--tipo cliente|proveedor] [--buscar <text>] [--pagina <n>] [--registros <n>] [--usuario <email>]
flags:
  --tipo        cliente or proveedor (default all; proveedor lists only proveedor-only rows)
  --buscar      search clientes and proveedores on the server
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
Lists the clientes and proveedores of the active CUIT (\`sosc-axi cuits use\` selects it).
The API cannot identify dual-role rows. They are labeled cliente and excluded by --tipo proveedor.
examples:
  sosc-axi clientes
  sosc-axi clientes --buscar "Banco de Galicia"
  sosc-axi clientes --tipo proveedor --pagina 2
`;

type Clipro = { id?: unknown; cuit?: unknown; clipro?: unknown };

async function run(args: string[]) {
  const { values } = parse("clientes", args, {
    tipo: { type: "string" },
    buscar: { type: "string" },
    pagina: { type: "string" },
    registros: { type: "string" },
    usuario: { type: "string" },
  });
  const tipo = oneOf("tipo", values.tipo, ["cliente", "proveedor"]);
  const pagina = positive("pagina", values.pagina, 1);
  const registros = positive("registros", values.registros, 50);
  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const search = values.buscar === undefined ? "" : `&txbuscar=${encodeURIComponent(values.buscar)}`;
  const listado = async (p: number, size: number, membership = false) => {
    const sides = membership || tipo === "cliente" ? "cliente=true" : "cliente=true&proveedor=true";
    const res = await api<{ paginas?: unknown; items?: Clipro[] }>(
      `/cliente/listado?pagina=${p}&registros=${size}&${sides}${search}`,
      { token: jwtc, usuario },
    );
    const rows = Array.isArray(res?.items) ? res.items : undefined;
    if (!membership && tipo !== "proveedor") return { rows: rows ?? [], paginas: num(res?.paginas) };

    const error = `Invalid ${membership ? "cliente" : "combined"} list on page ${p}`;
    if (!rows) throw new AxiError(`${error}: expected an items array`, "API_ERROR");
    if (!rows.length) return { rows, paginas: 0 };
    const count = res.paginas;
    if (count === null || count === undefined) return { rows, paginas: p + 1, unknownEnd: true };
    const paginas = typeof count === "number" || typeof count === "string" ? Number(count) : NaN;
    if (!Number.isSafeInteger(paginas) || paginas < p) {
      throw new AxiError(`${error}: expected paginas to be an integer of at least ${p}`, "API_ERROR");
    }
    return { rows, paginas };
  };

  // proveedor=true includes clientes even with cliente=false. Rows carry no role flags,
  // so only IDs absent from the cliente listing can be identified as proveedor-only.
  const clienteIds = async () => {
    const seen = new Set<string>();
    let reportedOverCap = false;
    for (let p = 1, total = 1; p <= total; p++) {
      if (tipo !== "proveedor" && p > 50) {
        if (!reportedOverCap && !(await listado(p, 50, true)).rows.length) break;
        throw new AxiError(
          "The cliente list has more than 50 pages (2,500 rows); cannot distinguish proveedores",
          "API_ERROR",
          [
            "Run with `--tipo cliente` to list clientes without classifying roles",
            "Run with `--tipo proveedor` to list proveedor-only rows",
          ],
        );
      }
      const { rows, paginas, unknownEnd } = await listado(p, 50, true);
      if (!rows.length) break;
      for (const c of rows) seen.add(str(c.id));
      if (!unknownEnd) reportedOverCap = paginas > 50;
      total = paginas;
    }
    return seen;
  };

  let items: Clipro[];
  let paginas: number;
  if (tipo === "proveedor") {
    const start = (pagina - 1) * registros;
    let total = 0;
    let clients: Set<string> | undefined;
    items = [];
    // Filter before cutting pages. Scan to the end for the filtered page count,
    // but retain only the rows on the requested page.
    for (let p = 1, last = 1; p <= last; p++) {
      const page = await listado(p, 50);
      if (!page.rows.length) break;
      clients ??= await clienteIds();
      for (const row of page.rows) {
        if (clients.has(str(row.id))) continue;
        if (total >= start && items.length < registros) items.push(row);
        total++;
      }
      last = page.paginas;
    }
    paginas = Math.ceil(total / registros);
  } else if (registros >= 16 && registros <= 50) {
    ({ rows: items, paginas } = await listado(pagina, registros));
  } else {
    // The API serves at least 16 and at most 50 rows per page whatever registros asks,
    // so other sizes are cut out of 50-row pages.
    const start = (pagina - 1) * registros;
    const first = Math.floor(start / 50) + 1;
    const want = start + registros - (first - 1) * 50;
    let p = first;
    let page = await listado(p, 50);
    const rows = [...page.rows];
    while (rows.length < want && page.rows.length === 50 && p < page.paginas) {
      page = await listado(++p, 50);
      rows.push(...page.rows);
    }
    items = rows.slice(start - (first - 1) * 50, want);
    // Only the last page's length gives the total, for the page count.
    if (page.rows.length === 50 && p < page.paginas) {
      p = page.paginas;
      page = await listado(p, 50);
    }
    paginas = Math.ceil(((p - 1) * 50 + page.rows.length) / registros);
  }
  const label = tipo === "proveedor" ? "proveedores" : "clientes";

  if (!items.length) return { clientes: pagina > 1 ? `0 ${label} on page ${pagina}` : `0 ${label}` };

  const clients = tipo ? undefined : await clienteIds();

  return {
    cuit: cuit.cuit,
    count: `${items.length} ${label}, page ${pagina} of ${paginas}`,
    clientes: items.map((c) => {
      const id = str(c.id);
      return {
        id,
        cuit: str(c.cuit),
        nombre: str(c.clipro),
        tipo: tipo ?? (clients?.has(id) ? "cliente" : "proveedor"),
      };
    }),
    ...(pagina < paginas ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {}),
  };
}

export const clientes: Command = {
  name: "clientes",
  summary: "List clientes and proveedores of the active CUIT",
  help,
  module: "Clientes y proveedores",
  run,
};
