import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { num, str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi productos [--usuario <email>]
Lists all productos of the active CUIT (\`sosc-axi cuits use\` selects it), with list price 1 and IVA rate.
examples:
  sosc-axi productos
`;

type Producto = Record<string, unknown>;

async function run(args: string[]) {
  const { values } = parse("productos", args, { usuario: { type: "string" } });

  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  // The spec documents pagination, but live calls ignored pagina/registros and returned the whole catalog.
  const { items } = await api<{ items: Producto[] }>("/producto/listado", { token: jwtc, usuario });

  if (!items.length) return { productos: "0 productos" };
  return {
    cuit: cuit.cuit,
    count: `${items.length} productos`,
    productos: items.map((p) => ({
      id: str(p.id),
      codigo: str(p.codigo),
      producto: str(p.producto),
      precio: num(p.precio1),
      iva: num(p.tasaiva),
    })),
  };
}

export const productos: Command = {
  name: "productos",
  summary: "List productos of the active CUIT",
  help,
  module: "Productos",
  run,
};
