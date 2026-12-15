import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi unidades [--usuario <email>]
Lists the units of measure available to the active CUIT for products and services.
examples:
  sosc-axi unidades
`;

type Unidad = { id: number; unidad: string };

async function run(args: string[]) {
  const { values } = parse("unidades", args, { usuario: { type: "string" } });
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const { items } = await api<{ items: Unidad[] }>("/unidad/listado", { token: jwtc, usuario });

  if (!items.length) return { unidades: "0 unidades" };
  return {
    count: `${items.length} unidades`,
    unidades: items.map((u) => ({ id: str(u.id), unidad: str(u.unidad) })),
  };
}

export const unidades: Command = {
  name: "unidades",
  summary: "List units of measure available to the active CUIT",
  help,
  module: "Catálogos",
  run,
};
