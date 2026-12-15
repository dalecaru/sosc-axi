import { api } from "../api.ts";
import { parse } from "../args.ts";
import { resolveAccount } from "../auth.ts";
import { str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi provincias [<busca>] [--usuario <email>]
Lists the provincias and their ids. With <busca>, searches on the server.
examples:
  sosc-axi provincias
  sosc-axi provincias "Buenos Aires"
`;

type Provincia = { id: number; provincia: string };

async function run(args: string[]) {
  const { values, positionals } = parse("provincias", args, { usuario: { type: "string" } }, 1);
  const [busca] = positionals;
  const [usuario, account] = resolveAccount(loadStore(), values.usuario);
  const path = `/provincia/listado${busca ? `/${encodeURIComponent(busca)}` : ""}`;
  const { items } = await api<{ items: Provincia[] }>(path, { token: account.jwt, usuario });

  if (!items.length) return { provincias: "0 provincias" };
  return {
    count: `${items.length} provincias`,
    provincias: items.map((p) => ({ id: str(p.id), provincia: str(p.provincia) })),
  };
}

export const provincias: Command = {
  name: "provincias",
  summary: "List provincias",
  help,
  module: "Catálogos",
  run,
};
