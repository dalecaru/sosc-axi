import { AxiError } from "axi-sdk-js";
import { api } from "./api.ts";
import { type Account, type Cuit, loadStore, type Store, saveStore } from "./store.ts";

// Agents never handle passwords: login prompts in the user's own terminal.
export const loginHint = (usuario?: string) =>
  `Ask the user to run \`sosc-axi login${usuario ? ` --usuario ${usuario}` : ""}\` in their own terminal (it prompts for the password)`;

export const allDisabledHint =
  "All linked CUITs are disabled. Check their status in SOS Contador, then run `sosc-axi cuits`";

/** The account selected by --usuario, or the default one. */
export function resolveAccount(store: Store, usuario?: string): [string, Account] {
  const name = usuario ?? store.default;
  const account = name ? store.accounts[name] : undefined;
  if (!name || !account) {
    throw new AxiError(name ? `${name} is not logged in` : "No SOS Contador account is logged in", "AUTH_REQUIRED", [
      loginHint(name),
    ]);
  }
  return [name, account];
}

// CUIT entries are found by shape in both the list and login responses:
// any object carrying a `cuit` plus an `idcuit`/`id`.
export function findCuits(payload: unknown): Cuit[] {
  const found = new Map<string, Cuit>();
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const id = o.idcuit ?? o.id_cuit ?? o.id;
    const cuit = String(o.cuit).replace(/\D/g, "");
    if (id != null && cuit.length >= 8) {
      const nombre = o.razonsocial ?? o.razon_social ?? o.nombre;
      found.set(String(id), {
        id: String(id),
        cuit,
        nombre: nombre ? String(nombre).trim() : undefined,
        habilitado: typeof o.habilitado === "number" ? o.habilitado : undefined,
      });
    }
    Object.values(o).forEach(walk);
  };
  walk(payload);
  return [...found.values()];
}

export function token(payload: unknown, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = (payload as Record<string, unknown> | null)?.[k];
    if (typeof v === "string" && v) return v.replace(/^bearer\s+/i, "");
  }
}

/**
 * Applies the CUITs the API reports disabled to the account: clears their selection and token,
 * then persists that to the stored account, only if it is still the same session.
 */
export function saveDisabled(usuario: string, account: Account, listed: Cuit[]): void {
  const disabled = new Set(listed.filter((c) => c.habilitado === 0).map((c) => c.id));
  if (!disabled.size) return;
  const mark = (a: Account) => {
    if (a.cuit && disabled.has(a.cuit)) a.cuit = undefined;
    for (const c of a.cuits) {
      if (!disabled.has(c.id)) continue;
      c.habilitado = 0;
      delete c.jwtc;
    }
  };
  mark(account);
  const store = loadStore();
  const stored = store.accounts[usuario];
  if (stored?.jwt !== account.jwt) return;
  mark(stored);
  saveStore(store);
}

export const cuitRows = (cuits: Cuit[], active?: string) =>
  cuits.map((c) => ({
    cuit: c.cuit,
    nombre: c.nombre ?? "",
    active: c.id === active ? "*" : "",
    status: c.habilitado === 0 ? "disabled" : "",
  }));

/** Fetches the per-CUIT token (jwtc) with the user token and caches it on the CUIT. */
export async function fetchCuitToken(account: Account, cuit: Cuit, usuario: string): Promise<string> {
  const res = await api(`/cuit/credentials/${encodeURIComponent(cuit.id)}`, { token: account.jwt, usuario });
  const jwtc = token(res, ["jwtc", "jwt", "token"]);
  if (!jwtc) throw new AxiError(`SOS Contador returned no credentials for CUIT ${cuit.cuit}`, "API_ERROR");
  cuit.jwtc = jwtc;
  return jwtc;
}

/** The account's active CUIT and its token, for business endpoints (`TokenCuit` in the spec). */
export async function activeCuit(store: Store, usuario?: string): Promise<[string, Cuit, string]> {
  const [name, account] = resolveAccount(store, usuario);
  const cuit = account.cuits.find((c) => c.id === account.cuit);
  if (!cuit) {
    throw new AxiError(`No active CUIT for ${name}`, "VALIDATION_ERROR", [
      "Run `sosc-axi cuits use <cuit>` to select the CUIT to work with",
    ]);
  }
  if (!cuit.jwtc) {
    await fetchCuitToken(account, cuit, name);
    saveStore(store);
  }
  return [name, cuit, cuit.jwtc!];
}
