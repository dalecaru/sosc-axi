import { api } from "../api.ts";
import { parse } from "../args.ts";
import { resolveAccount } from "../auth.ts";
import { str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi provincias [--usuario <email>]
Lists the provincias and their ids.
examples:
  sosc-axi provincias
`;

type Provincia = { id?: unknown; provincia?: unknown; nombre?: unknown; descripcion?: unknown };

async function run(args: string[]) {
  const { values } = parse("provincias", args, { usuario: { type: "string" } });
  const [usuario, account] = resolveAccount(loadStore(), values.usuario);
  const res = await api<Provincia[] | { items?: Provincia[] }>("/provincia/listado", { token: account.jwt, usuario });
  const items = (Array.isArray(res) ? res : res?.items) ?? [];

  if (!items.length) return { provincias: "0 provincias" };
  return {
    count: `${items.length} provincias`,
    provincias: items.map((p) => ({ id: str(p.id), provincia: str(p.provincia ?? p.nombre ?? p.descripcion) })),
  };
}

export const provincias: Command = {
  name: "provincias",
  summary: "List provincias",
  help,
  module: "Catálogos",
  run,
};
