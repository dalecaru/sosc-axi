import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { AxiError } from "axi-sdk-js";
import { api } from "../api.ts";
import { parse } from "../args.ts";
import { cuitRows, findCuits, loginHint, token } from "../auth.ts";
import { type Account, type Cuit, loadStore, saveStore, tokenStatus } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi login [--usuario <email>] [--password-stdin]
flags:
  --usuario <email>   SOS Contador user (prompted when omitted)
  --password-stdin    read the password from stdin, for CI and scripts
Prompts for the user and password in a terminal, stores the session token (never
the password), makes it the default account and lists its CUITs. Log in several
users to work with multiple accounts. Agents: ask the user to run this themselves.
examples:
  sosc-axi login
  sosc-axi login --usuario ana@estudio.com
`;

/** Terminal prompts, on stderr so stdout stays TOON. Swappable in tests. */
export const tty = {
  interactive: () => Boolean(process.stdin.isTTY),
  async ask(question: string, hidden = false, input: NodeJS.ReadableStream = process.stdin): Promise<string> {
    const output = process.stderr;
    const muted = new Writable({ write: (_chunk, _enc, done) => done() });
    const rl = createInterface({ input, output: hidden ? muted : output, terminal: hidden });
    rl.on("SIGINT", () => process.exit(130)); // raw mode swallows Ctrl+C otherwise
    if (hidden) output.write(question);
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
      if (hidden) output.write("\n");
    }
  },
};

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, "");
}

async function run(args: string[]) {
  const { values } = parse("login", args, { usuario: { type: "string" }, "password-stdin": { type: "boolean" } });
  let usuario = values.usuario;
  let password = values["password-stdin"] ? await readStdin() : "";
  if (tty.interactive()) {
    usuario ||= await tty.ask("SOS Contador usuario (email): ");
    password ||= await tty.ask("Password: ", true);
  }
  if (!usuario || !password) {
    throw new AxiError("login needs the user's terminal to prompt for the password", "VALIDATION_ERROR", [
      loginHint(usuario),
    ]);
  }

  const res = await api("/login", { method: "POST", body: { usuario, password }, usuario });
  const jwt = token(res, ["jwt", "token"]);
  if (!jwt) throw new AxiError("Login failed: invalid usuario or password", "AUTH_REQUIRED", [loginHint(usuario)]);

  const listed = findCuits(await api("/cuit/listado", { token: jwt, usuario }));
  const cuits = listed.length ? listed : findCuits(res);

  const store = loadStore();
  const previousId = store.accounts[usuario]?.cuit;
  let kept: Cuit | undefined;
  let available = 0;
  let candidate: Cuit | undefined;
  for (const cuit of cuits) {
    if (cuit.habilitado === 0) continue;
    available++;
    candidate = cuit;
    if (cuit.id === previousId) kept = cuit;
  }
  const active = kept ?? (available === 1 ? candidate : undefined);
  const account: Account = { jwt, cuits, cuit: active?.id };
  store.accounts[usuario] = account;
  store.default = usuario;
  saveStore(store);

  return {
    login: `${usuario} logged in (default account)`,
    session: tokenStatus(jwt),
    count: `${available} CUITs available`,
    cuits: cuitRows(cuits, account.cuit),
    help: active
      ? [`Active CUIT: ${active.cuit}. Run \`sosc-axi cuits use <cuit>\` to switch`]
      : available
        ? ["Run `sosc-axi cuits use <cuit>` to select the CUIT to work with"]
        : [
            cuits.length
              ? "All linked CUITs are disabled. Check their status in SOS Contador, then run `sosc-axi cuits`"
              : "This user has no CUITs yet. Add one in SOS Contador, then run `sosc-axi cuits`",
          ],
  };
}

export const login: Command = {
  name: "login",
  summary: "Log in a SOS Contador user (multiple accounts supported)",
  help,
  module: "Acceso",
  run,
};
