import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { cents, dateRange, nextDay, num, positive, str, year } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi mayor <cuenta> [--ejercicio <AAAA> | --desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
flags:
  --ejercicio   year in which the fiscal period closes (default current year when no range is given)
  --desde       start date (AAAA-MM-DD, inclusive; requires --hasta)
  --hasta       end date (AAAA-MM-DD, inclusive; cannot combine the range with --ejercicio)
  --pagina      page number (default 1)
  --registros   rows per page (default 50)
Lists the libro mayor (general ledger) movements of the active CUIT (\`sosc-axi cuits use\` selects it)
for a date range or the whole fiscal period, using its actual start and end dates rather than the calendar year.
<cuenta> is a code from \`sosc-axi cuentas\`, a prefix like 01.01.01, or 0 for all cuentas.
\`sosc-axi sumasysaldos\` totals each cuenta between dates.
examples:
  sosc-axi mayor 01.01.01.001.001
  sosc-axi mayor 01.01.01 --ejercicio 2025 --pagina 2
  sosc-axi mayor 01.01.01 --desde 2025-09-01 --hasta 2025-09-30
`;

type Movimiento = Record<string, unknown>;

async function run(args: string[]) {
  const { values, positionals } = parse(
    "mayor",
    args,
    {
      ejercicio: { type: "string" },
      desde: { type: "string" },
      hasta: { type: "string" },
      pagina: { type: "string" },
      registros: { type: "string" },
      usuario: { type: "string" },
    },
    1,
  );
  const cuenta = positionals[0];
  if (!cuenta || !/^\d+(\.\d+)*$/.test(cuenta)) {
    throw new AxiError("cuenta code is required, e.g. 01.01.01.001.001", "VALIDATION_ERROR", [
      "Run `sosc-axi cuentas` to list cuenta codes",
    ]);
  }
  const range = dateRange(values, "ejercicio", "mayor 0");
  const pagina = positive("pagina", values.pagina, 1);
  const registros = positive("registros", values.registros, 50);
  // The API reads pagina as a 1-based row offset, not the page number the spec says (re-checked live in #77).
  const query = new URLSearchParams({
    arbol: cuenta,
    pagina: String((pagina - 1) * registros + 1),
    registros: String(registros),
  });

  let path = "/mayor/listado";
  let period: string;
  if (range) {
    // Both bounds are inclusive, but the API interprets each date one day early (confirmed live in #90).
    query.set("fechadesde", nextDay(range.from));
    query.set("fechahasta", nextDay(range.to));
    period = `${range.from} to ${range.to}`;
  } else {
    const ejercicio = year("ejercicio", values.ejercicio ?? String(new Date().getFullYear()));
    path += `/${ejercicio}`;
    period = ejercicio;
  }

  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  let res: { items?: Movimiento[] };
  try {
    res = await api(`${path}?${query}`, { token: jwtc, usuario });
  } catch (error) {
    // A cuenta the CUIT does not have crashes the API with "reading 'fechadesde'".
    if ((error as AxiError).code === "API_ERROR" && /fechadesde/.test((error as Error).message)) {
      throw new AxiError(`cuenta ${cuenta} not found for the active CUIT`, "NOT_FOUND", [
        "Run `sosc-axi cuentas` to list cuenta codes",
      ]);
    }
    throw error;
  }
  const items = Array.isArray(res?.items) ? res.items : [];
  const when = `cuenta ${cuenta} in ${period}`;

  if (!items.length)
    return { mayor: pagina > 1 ? `0 movimientos on page ${pagina} (${when})` : `0 movimientos for ${when}` };
  return {
    cuit: cuit.cuit,
    count: `${items.length} movimientos for ${when}, page ${pagina}`,
    // montosaldo is debe - haber of the row, not the running saldo the spec implies (re-checked live in #77), so it is left out.
    movimientos: items.map((m) => ({
      fecha: str(m.fecha).slice(0, 10),
      cuenta: str(m.cuenta),
      comprobante: str(m.numero),
      clipro: str(m.clipro),
      cuit: str(m.cuit),
      debe: cents(num(m.montodebe)),
      haber: cents(num(m.montohaber)),
    })),
    ...(items.length === registros ? { help: [`Run with \`--pagina ${pagina + 1}\` for more`] } : {}),
  };
}

export const mayor: Command = {
  name: "mayor",
  summary: "Libro mayor (general ledger) of the active CUIT for an ejercicio or date range",
  help,
  module: "Mayor",
  run,
};
