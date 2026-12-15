import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi modificadores [--usuario <email>]
Lists the grupos de modificadores and the product IDs in each group.
examples:
  sosc-axi modificadores
`;

type Grupo = { id: number; grupomodificador: string; productos: number[] };

async function run(args: string[]) {
  const { values } = parse("modificadores", args, { usuario: { type: "string" } });
  const [usuario, , jwtc] = await activeCuit(loadStore(), values.usuario);
  const { items } = await api<{ items: Grupo[] }>("/grupomodificador/listado", { token: jwtc, usuario });

  if (!items.length) return { grupos: "0 grupos" };
  return {
    count: `${items.length} grupos`,
    grupos: items.map((g) => ({
      id: str(g.id),
      grupo: str(g.grupomodificador),
      ...(g.productos.length && { modificadores: g.productos.map((id) => ({ id: str(id) })) }),
    })),
  };
}

export const modificadores: Command = {
  name: "modificadores",
  summary: "List grupos de modificadores",
  help,
  module: "Grupos de modificadores",
  run,
};
