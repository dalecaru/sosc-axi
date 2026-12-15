import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import {
  activeCuit,
  allDisabledHint,
  cuitRows,
  fetchCuitToken,
  listCuits,
  resolveAccount,
  saveDisabled,
} from "../auth.ts";
import { str } from "../comprobantes.ts";
import { type Account, type Cuit, loadStore, saveStore, tokenStatus } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi cuits [--usuario <email>] | sosc-axi cuits use <cuit> [--usuario <email>]
       sosc-axi cuits sct|ccma [--usuario <email>]
Lists the CUITs linked to the account, including disabled CUITs. \`use\` selects
an enabled CUIT and fetches its credentials. \`sct\` shows the last stored Sistema de Cuentas
Tributarias debt; \`ccma\` shows monotributo/autónomos debit and credit balances and send settings
when a calculation is available. Neither command requests a refresh from ARCA.
examples:
  sosc-axi cuits
  sosc-axi cuits use 20123456789
  sosc-axi cuits use 30712345671 --usuario ana@estudio.com
  sosc-axi cuits sct
`;

/** Replaces the cached CUITs with the API list in memory, keeping tokens; only disables are saved here. */
async function refreshCuits(usuario: string, account: Account): Promise<Cuit[]> {
  const listed = await listCuits(account.jwt, usuario);
  saveDisabled(usuario, account, listed);
  for (const c of listed) c.jwtc = account.cuits.find((old) => old.id === c.id)?.jwtc;
  account.cuits = listed;
  return listed;
}

async function run(args: string[]) {
  if (args[0] === "use") return use(args.slice(1));
  if (args[0] === "sct" || args[0] === "ccma") return summary(args[0], args.slice(1));

  const { values } = parse("cuits", args, { usuario: { type: "string" } });
  const store = loadStore();
  const [usuario, account] = resolveAccount(store, values.usuario);
  const listed = await refreshCuits(usuario, account);
  saveStore(store);

  if (!listed.length) return { cuits: `0 CUITs available for ${usuario}` };
  return {
    usuario,
    count: `${listed.length} CUITs`,
    cuits: cuitRows(listed, account.cuit),
    help: [
      listed.every((c) => c.habilitado === 0)
        ? allDisabledHint
        : "Run `sosc-axi cuits use <cuit>` to select the CUIT to work with",
    ],
  };
}

async function use(args: string[]) {
  const { values, positionals } = parse("cuits use", args, { usuario: { type: "string" } }, 1);
  const wanted = positionals[0]?.replace(/\D/g, "");
  if (wanted?.length !== 11)
    throw new AxiError("CUIT number (11 digits) is required", "VALIDATION_ERROR", ["sosc-axi cuits use 20123456789"]);

  const store = loadStore();
  const [usuario, account] = resolveAccount(store, values.usuario);
  const match = (list: Cuit[]) => list.find((c) => c.cuit === wanted);

  const cuit = match(account.cuits) ?? match(await refreshCuits(usuario, account));
  if (!cuit) {
    throw new AxiError(`CUIT ${wanted} is not available for ${usuario}`, "NOT_FOUND", [
      "Run `sosc-axi cuits` to list the CUITs this account can use",
    ]);
  }

  if (cuit.habilitado === 0) {
    throw new AxiError(`CUIT ${wanted} is disabled for ${usuario}`, "VALIDATION_ERROR", [
      "Run `sosc-axi cuits` to list the CUITs and select one that is not disabled",
    ]);
  }

  const jwtc = await fetchCuitToken(account, cuit, usuario);
  const already = account.cuit === cuit.id;
  account.cuit = cuit.id;
  saveStore(store);

  return {
    cuit: `${cuit.cuit}${cuit.nombre ? ` (${cuit.nombre})` : ""} ${already ? "is already active, credentials refreshed" : "is now active"} for ${usuario}`,
    session: tokenStatus(jwtc),
  };
}

// SCT debt and CCMA balances and send settings use flat prefixed fields.
async function summary(sub: "sct" | "ccma", args: string[]) {
  const { values } = parse(`cuits ${sub}`, args, { usuario: { type: "string" } });
  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = (await api<Record<string, unknown>>(`/cuit/${sub}`, { token: jwtc, usuario })) ?? {};
  if (!res[`${sub}_fechadecalculo`]) return { [sub]: `no ${sub.toUpperCase()} data calculated for ${cuit.cuit}` };
  const fields = Object.entries(res).map(([k, v]) => [
    k.replace(`${sub}_`, ""),
    k.endsWith("fechadecalculo") ? str(v).slice(0, 10) : str(v),
  ]);
  return { cuit: cuit.cuit, [sub]: Object.fromEntries(fields) };
}

export const cuits: Command = {
  name: "cuits",
  summary: "List and select CUITs; `sct` shows tax debt, `ccma` shows balances and send settings",
  help,
  module: "CUIT",
  run,
};
