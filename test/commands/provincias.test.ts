import { expect, test } from "bun:test";
import { provincias } from "../../src/commands/provincias.ts";
import { expectAxiError, mockApi, seed, useSandbox } from "../helpers.ts";

useSandbox();

const loggedIn = () =>
  seed({
    default: "ana@x.com",
    accounts: { "ana@x.com": { jwt: "u", cuits: [] } },
  });

test("lists provincias", async () => {
  loggedIn();
  const calls = mockApi({
    "GET /provincia/listado": {
      items: [
        { id: 7, provincia: "Buenos Aires " },
        { id: 1, provincia: "Córdoba" },
      ],
    },
  });
  expect(await provincias.run([], undefined)).toEqual({
    count: "2 provincias",
    provincias: [
      { id: "7", provincia: "Buenos Aires" },
      { id: "1", provincia: "Córdoba" },
    ],
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.auth).toBe("Bearer u");
});

test("searches provincias with an encoded path segment and the selected user's token", async () => {
  seed({
    default: "ana@x.com",
    accounts: {
      "ana@x.com": { jwt: "u", cuits: [] },
      "beto@x.com": { jwt: "b", cuits: [] },
    },
  });
  const calls = mockApi({
    "GET /provincia/listado/C%C3%B3rdoba%20%2F%20Capital": { items: [{ id: 1, provincia: "Córdoba" }] },
  });
  expect(await provincias.run(["Córdoba / Capital", "--usuario", "beto@x.com"], undefined)).toEqual({
    count: "1 provincias",
    provincias: [{ id: "1", provincia: "Córdoba" }],
  });
  expect(calls[0]!.auth).toBe("Bearer b");
});

test("rejects a second search argument", async () => {
  await expectAxiError(
    provincias.run(["Buenos", "Aires"], undefined),
    "VALIDATION_ERROR",
    "unexpected argument Aires for `provincias`",
  );
});

test("empty listing", async () => {
  loggedIn();
  mockApi({ "GET /provincia/listado": { items: [] } });
  expect(await provincias.run([], undefined)).toEqual({ provincias: "0 provincias" });
});

test("an unknown flag lists the valid ones", async () => {
  loggedIn();
  const error = await expectAxiError(
    provincias.run(["--pagina", "2"], undefined),
    "VALIDATION_ERROR",
    "unknown flag --pagina for `provincias`",
  );
  expect(error.suggestions).toEqual(["valid flags for `provincias`: --usuario (--help always allowed)"]);
});
