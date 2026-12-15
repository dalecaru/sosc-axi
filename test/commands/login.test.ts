import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { login, tty } from "../../src/commands/login.ts";
import { loadStore } from "../../src/store.ts";
import { expectAxiError, jwt, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const TOKEN = jwt({ idusuario: 1 });
const CUITS = {
  items: [
    { id: 11, cuit: "20123456789", razonsocial: "Ana Perez" },
    { id: 22, cuit: "30712345671", razonsocial: "Estudio SRL" },
  ],
};
/** Simulates a terminal answering the prompts in order. */
function terminal(...answers: string[]) {
  spyOn(tty, "interactive").mockReturnValue(true);
  const ask = spyOn(tty, "ask");
  for (const a of answers) ask.mockResolvedValueOnce(a);
  return ask;
}
const ok = (listado: unknown = CUITS) => mockApi({ "POST /login": { jwt: TOKEN }, "GET /cuit/listado": listado });

test("wraps the acceso module", () => {
  expect(login.module).toBe("Acceso");
});

describe("validation", () => {
  test("without a terminal, asks for the user to log in instead of prompting", async () => {
    const err = await expectAxiError(login.run([], undefined), "VALIDATION_ERROR", "needs the user's terminal");
    expect(err.suggestions[0]).toContain("Ask the user to run `sosc-axi login`");
  });

  test("without a terminal and no password, keeps the usuario in the hint", async () => {
    const err = await expectAxiError(login.run(["--usuario", "ana@x.com"], undefined), "VALIDATION_ERROR");
    expect(err.suggestions[0]).toContain("sosc-axi login --usuario ana@x.com");
  });

  test("rejects unknown flags", async () => {
    await expectAxiError(
      login.run(["--password", "x"], undefined),
      "VALIDATION_ERROR",
      "unknown flag --password for `login`",
    );
  });
});

describe("tty", () => {
  test("is interactive only on a terminal", () => {
    expect(tty.interactive()).toBe(Boolean(process.stdin.isTTY));
  });

  test("reads a visible answer by default, then releases the input", async () => {
    const write = spyOn(process.stderr, "write").mockImplementation(() => true);
    const input = new PassThrough();
    const answer = tty.ask("usuario: ", undefined, input);
    input.write(" ana@x.com \n");
    expect(await answer).toBe("ana@x.com");
    expect(write.mock.calls.map((c) => String(c[0])).join("")).toBe("usuario: ");
    expect(input.listenerCount("data")).toBe(0);
  });

  test("reads a hidden answer without echoing it", async () => {
    const write = spyOn(process.stderr, "write").mockImplementation(() => true);
    const input = new PassThrough();
    const answer = tty.ask("Password: ", true, input);
    input.end("secret\n");
    expect(await answer).toBe("secret");
    expect(write.mock.calls.map((c) => String(c[0])).join("")).toBe("Password: \n");
  });

  test("Ctrl+C at the hidden prompt exits 130", async () => {
    spyOn(process.stderr, "write").mockImplementation(() => true);
    const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const input = new PassThrough();
    const answer = tty.ask("Password: ", true, input);
    input.write("\x03");
    input.end("x\n");
    await answer;
    expect(exit).toHaveBeenCalledWith(130);
    exit.mockRestore();
  });
});

describe("login", () => {
  test("posts credentials, stores the token (never the password) and lists CUITs", async () => {
    const ask = terminal("secret");
    const calls = ok();

    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as Record<string, unknown>;

    expect(calls).toEqual([
      { method: "POST", path: "/login", auth: undefined, body: { usuario: "ana@x.com", password: "secret" } },
      { method: "GET", path: "/cuit/listado", auth: `Bearer ${TOKEN}`, body: undefined },
    ]);
    expect(ask).toHaveBeenCalledWith("Password: ", true);
    expect(out.login).toBe("ana@x.com logged in (default account)");
    expect(out.count).toBe("2 CUITs available");
    expect(out.help).toEqual(["Run `sosc-axi cuits use <cuit>` to select the CUIT to work with"]);
    expect(out.cuits).toEqual([
      { cuit: "20123456789", nombre: "Ana Perez", active: "", status: "" },
      { cuit: "30712345671", nombre: "Estudio SRL", active: "", status: "" },
    ]);
    const store = loadStore();
    expect(store.default).toBe("ana@x.com");
    expect(store.accounts["ana@x.com"]!.jwt).toBe(TOKEN);
    expect(readFileSync(join(process.env.SOSC_AXI_HOME!, "accounts.json"), "utf8")).not.toContain("secret");
  });

  async function withStdin(chunks: string[], isTTY: boolean, fn: () => Promise<void>) {
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    Object.defineProperty(process, "stdin", {
      value: Object.assign(Readable.from(chunks), { isTTY }),
      configurable: true,
    });
    try {
      await fn();
    } finally {
      Object.defineProperty(process, "stdin", stdin);
    }
  }

  test("--password-stdin reads the password from stdin, trimming only the trailing newline", async () => {
    await withStdin(["se\nc", "ret\n"], false, async () => {
      const calls = ok();
      await login.run(["--usuario", "ana@x.com", "--password-stdin"], undefined);
      expect(calls[0]!.body).toEqual({ usuario: "ana@x.com", password: "se\ncret" });
    });
  });

  test("--password-stdin on a terminal prompts instead", async () => {
    await withStdin(["typed\n"], true, async () => {
      terminal("secret");
      const calls = ok();
      await login.run(["--usuario", "ana@x.com", "--password-stdin"], undefined);
      expect(calls[0]!.body).toEqual({ usuario: "ana@x.com", password: "secret" });
    });
  });

  test("prompts for the usuario too when omitted", async () => {
    const ask = terminal("ana@x.com", "secret");
    const calls = ok();
    await login.run([], undefined);
    expect(ask.mock.calls).toEqual([["SOS Contador usuario (email): "], ["Password: ", true]]);
    expect(calls[0]!.body).toEqual({ usuario: "ana@x.com", password: "secret" });
  });

  test("auto-selects the only CUIT", async () => {
    terminal("secret");
    ok({ items: [CUITS.items[0]] });
    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as { help: string[] };
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBe("11");
    expect(out.help[0]).toContain("Active CUIT: 20123456789");
  });

  test("does not auto-select the sole CUIT when it is disabled", async () => {
    terminal("secret");
    ok({ items: [{ ...CUITS.items[0], habilitado: 0 }] });

    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as Record<string, unknown>;

    expect(out.count).toBe("0 CUITs available");
    expect(out.cuits).toEqual([{ cuit: "20123456789", nombre: "Ana Perez", active: "", status: "disabled" }]);
    const account = loadStore().accounts["ana@x.com"]!;
    expect(account.cuit).toBeUndefined();
    expect(account.cuits[0]!.habilitado).toBe(0);
  });

  test("re-login replaces a disabled selection with the only enabled CUIT", async () => {
    terminal("secret");
    seed({ accounts: { "ana@x.com": { jwt: "old", cuits: [], cuit: "11" } } });
    ok({
      items: [
        { ...CUITS.items[0], habilitado: 0 },
        { ...CUITS.items[1], habilitado: 1 },
      ],
    });

    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as { help: string[] };

    expect(loadStore().accounts["ana@x.com"]!.cuit).toBe("22");
    expect(out.help[0]).toContain("Active CUIT: 30712345671");
  });

  test("re-login keeps the previously active CUIT", async () => {
    terminal("secret");
    seed({ default: "ana@x.com", accounts: { "ana@x.com": { jwt: "old", cuits: [], cuit: "22" } } });
    ok();
    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as { help: string[] };
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBe("22");
    expect(out.help).toEqual(["Active CUIT: 30712345671. Run `sosc-axi cuits use <cuit>` to switch"]);
  });

  test("re-login drops a previously active CUIT that is gone", async () => {
    terminal("secret");
    seed({ default: "ana@x.com", accounts: { "ana@x.com": { jwt: "old", cuits: [], cuit: "99" } } });
    ok();
    await login.run(["--usuario", "ana@x.com"], undefined);
    expect(loadStore().accounts["ana@x.com"]!.cuit).toBeUndefined();
  });

  test("accepts the token under a token key", async () => {
    terminal("secret");
    mockApi({ "POST /login": { token: TOKEN }, "GET /cuit/listado": CUITS });
    await login.run(["--usuario", "ana@x.com"], undefined);
    expect(loadStore().accounts["ana@x.com"]!.jwt).toBe(TOKEN);
  });

  test("falls back to the CUITs embedded in the login response", async () => {
    terminal("secret");
    mockApi({
      "POST /login": { jwt: TOKEN, cuits: [{ id: 5, cuit: "27111111111" }] },
      "GET /cuit/listado": { items: [] },
    });
    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as Record<string, unknown>;
    expect(out.count).toBe("1 CUITs available");
  });

  test("user without CUITs gets a next step", async () => {
    terminal("secret");
    ok({ items: [] });
    const out = (await login.run(["--usuario", "ana@x.com"], undefined)) as { help: string[] };
    expect(out.help[0]).toContain("no CUITs yet");
  });

  test("bad credentials show the API message and a re-login hint without storing a session", async () => {
    terminal("nope");
    mockApi({ "POST /login": { error: "Error: Usuario o clave no válidos" } });
    const e = await expectAxiError(
      login.run(["--usuario", "ana@x.com"], undefined),
      "AUTH_REQUIRED",
      "Not authorized: Usuario o clave no válidos",
    );
    expect(e.suggestions).toEqual([
      "Ask the user to run `sosc-axi login --usuario ana@x.com` in their own terminal (it prompts for the password)",
    ]);
    expect(loadStore().accounts).toEqual({});
  });

  test("fails when the API returns no token", async () => {
    terminal("secret");
    mockApi({ "POST /login": {} });
    const e = await expectAxiError(
      login.run(["--usuario", "ana@x.com"], undefined),
      "AUTH_REQUIRED",
      /^Login failed: invalid usuario or password$/,
    );
    expect(e.suggestions).toEqual([
      "Ask the user to run `sosc-axi login --usuario ana@x.com` in their own terminal (it prompts for the password)",
    ]);
  });
});
