import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi cuentas [<busca>] [--usuario <email>]
Lists the plan de cuentas (chart of accounts) of the active CUIT (\`sosc-axi cuits use\` selects it): id, code,
name, rubro and tipo of every cuenta. <busca> keeps the ones whose code, name or rubro contain it.
The id is the cuid of \`sosc-axi asientos\` imputaciones; the code feeds \`sosc-axi mayor <codigo>\`.
tipo comes from the code (01 activo, 02 pasivo, 03 patrimonio, 04.01 ingreso, 04.02 egreso; blank otherwise):
activo and egreso grow on the debe, pasivo, patrimonio and ingreso on the haber. Contra cuentas such as
amortizaciones acumuladas go the other way.
examples:
  sosc-axi cuentas
  sosc-axi cuentas banco
  sosc-axi cuentas 01.01.01
`;

type Cuenta = { id?: unknown; rubro?: unknown; arbol?: unknown; cuenta?: unknown };

/** "01.01.01.003.001 Banco Galicia" -> "Banco Galicia"; rubros carry their code as "01.01.01.003.Banco". */
const name = (v: unknown) => str(v).replace(/^[\d.]+\s*/, "");

/** The standard plan SOS Contador seeds every CUIT with groups cuentas by the first segments of the code. */
const TIPOS: [string, string][] = [
  ["01.", "activo"],
  ["02.", "pasivo"],
  ["03.", "patrimonio"],
  ["04.01.", "ingreso"],
  ["04.02.", "egreso"],
];
const tipo = (codigo: string) => TIPOS.find(([prefix]) => codigo.startsWith(prefix))?.[1] ?? "";

/** Case and accent insensitive, so "credito" finds "Crédito". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function run(args: string[]) {
  const { values, positionals } = parse("cuentas", args, { usuario: { type: "string" } }, 1);
  const busca = fold(positionals[0] ?? "");
  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<{ items?: Cuenta[] }>("/cuentacontable/listado", { token: jwtc, usuario });
  const items = Array.isArray(res?.items) ? res.items : [];
  const warning = items.length === 500 ? { help: ["The API returned 500 rows; the list may be truncated"] } : {};
  // Rows without id are rubro headings, not cuentas; each cuenta names its rubro anyway.
  const rows = items
    .filter((c) => c.id != null)
    .map((c) => {
      const codigo = str(c.arbol);
      return { id: str(c.id), codigo, cuenta: name(c.cuenta), rubro: name(c.rubro), tipo: tipo(codigo) };
    })
    .filter((c) => fold(`${c.codigo} ${c.cuenta} ${c.rubro}`).includes(busca));

  if (!rows.length) return { cuentas: busca ? `0 cuentas matching ${positionals[0]}` : "0 cuentas", ...warning };
  return { cuit: cuit.cuit, count: `${rows.length} cuentas`, cuentas: rows, ...warning };
}

export const cuentas: Command = {
  name: "cuentas",
  summary: "Plan de cuentas (chart of accounts) of the active CUIT, with the tipo of each cuenta",
  help,
  module: "Cuentas contables",
  run,
};
