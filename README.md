<h1 align="center">sosc-axi</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/sosc-axi"><img alt="npm" src="https://img.shields.io/npm/v/sosc-axi?style=flat-square" /></a>
  <a href="https://github.com/dalecaru/sosc-axi/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/dalecaru/sosc-axi/ci.yml?branch=main&style=flat-square&label=ci" /></a>
  <a href="https://github.com/dalecaru/sosc-axi/actions/workflows/release-please.yml"><img alt="Release" src="https://img.shields.io/github/actions/workflow/status/dalecaru/sosc-axi/release-please.yml?branch=main&style=flat-square&label=release" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-blue?style=flat-square" />
</p>

Agent-ergonomic CLI for the [SOS Contador](https://www.sos-contador.com) accounting API (Argentina), built on the [AXI](https://axi.md) conventions: token-efficient [TOON](https://toonformat.dev) output, structured errors on stdout, next-step hints, and no interactive prompts (except `login`, which the user runs in their own terminal).

## Use

```sh
npx -y sosc-axi                # no install, always the latest release
npm install -g sosc-axi        # or install it as `sosc-axi`
```

The examples below use the installed `sosc-axi`; with npx, prefix them with `npx -y`.

## Accounts and CUITs

SOS Contador authenticates a **user** (`POST /login`) and then each **CUIT** the user can access (`GET /cuit/credentials/:idcuit`). `sosc-axi` stores both tokens per account, so several users and CUITs can be used side by side. Passwords are never stored.

Log in from your own terminal, not through an agent: `login` prompts for the user and password, so the agent never sees them. Agents only use the stored session.

```sh
sosc-axi login                       # prompts for usuario and password
sosc-axi status                      # check the session and active CUIT against the API
sosc-axi cuits                       # linked CUITs, including disabled ones
sosc-axi cuits use 20123456789       # select the working CUIT
sosc-axi cuits sct                   # last stored SCT debt of the active CUIT (ccma: balances, send settings)
sosc-axi login --usuario bob@estudio.com   # add another account
sosc-axi accounts                    # list logged-in accounts
sosc-axi accounts use ana@estudio.com
sosc-axi cuits --usuario bob@estudio.com   # act as a non-default account
sosc-axi logout [--usuario <email>]
```

`cuits` marks disabled CUITs. They cannot be selected with `cuits use`. Login auto-selects only when there is exactly one available CUIT and no previous selection to keep.

Sessions live in `~/.config/sosc-axi/accounts.json` (mode 0600). Override with `SOSC_AXI_HOME` or `XDG_CONFIG_HOME`.

If a command reports `AUTH_REQUIRED`, follow its hint to log in again for that account.

| Env | Purpose |
| --- | --- |
| `SOSC_API_URL` | API base URL (default `https://api.sos-contador.com/api-comunidad`) |
| `SOSC_DEBUG=1` | log API responses to stderr, tokens redacted |

## Ventas, compras, cobros, pagos and recibos

Listings and detail for the active CUIT, 50 rows per page:

```sh
sosc-axi ventas                                   # facturas of this month
sosc-axi ventas --modo notascredito --cae sincae --periodo mes_anterior
sosc-axi ventas --modo todas
sosc-axi compras --periodo mes --proveedor 82
sosc-axi compras --desde 2026-01-01 --hasta 2026-03-31 --pagina 2
sosc-axi pagos --desde 2026-09-01 --hasta 2026-09-30
sosc-axi ventas --cliente 25101884 --desde 2026-01-01 --hasta 2026-06-30
sosc-axi ventas --puntoventa 5 --tipo F --numero 100-110   # this month unless --desde/--hasta
sosc-axi compras --proveedor 8769368 --tipo C    # C nota de crédito, D nota de débito
sosc-axi ventas view 933742304                    # one invoice with imputaciones and productos
sosc-axi cobros --periodo mes_anterior            # money in
sosc-axi pagos view 930159905                     # one payment with imputaciones
sosc-axi recibos                                  # receipts, list only
```

`--periodo` is `hoy`, `ayer`, `semana`, `mes` (default) or `mes_anterior`; for ventas, compras, cobros and pagos `--desde/--hasta` (AAAA-MM-DD) selects a range instead (the API has no range for recibos). Ventas and compras also filter by `--numero`, `--puntoventa`, `--tipo` and `--cliente`/`--proveedor` (ids from `sosc-axi clientes`), within `--desde/--hasta` or this month. A single `--proveedor` without `--numero`, `--puntoventa` or `--tipo` also works with `--periodo`.

Standard ventas and compras listings ask the API to exclude deleted rows before pagination. Searches using `--numero`, `--puntoventa`, `--tipo`, `--cliente` or multiple `--proveedor` IDs, and cobros, pagos and recibos listings, rely on local filtering and can return short pages. All listings hide any rows the API still marks as deleted and suggest the next page when the raw API page is full.

## Issuing ventas

`ventas create` issues a real fiscal document (factura, nota de crédito or nota de débito) from a JSON body shaped like `PUT /venta` in the [API docs](#api-spec) (`fcncnd` is `F`, `C` or `D`). It is validated before anything is sent:

```sh
sosc-axi ventas create --file venta.json --dry-run   # validate and show the request, send nothing
sosc-axi ventas create --file venta.json --cae       # create it and ask AFIP for the CAE
cat venta.json | sosc-axi ventas create --file -     # from stdin, saved without CAE
sosc-axi ventas update 933742304 --file venta.json   # replace it with the whole JSON (--dry-run works too)
sosc-axi ventas delete 933742304 --yes               # SOS Contador decides whether a venta with CAE can go
sosc-axi ventas archive 933742304                    # mark it archived
sosc-axi ventas cae 933742304                        # CAE state: authorized (CAE, vencimiento), pending, rejected, not requested
sosc-axi ventas pdf 933742304                        # saves 933742304.pdf (--output <file>, - for stdout)
sosc-axi ventas email 933742304 933742305            # to the email on file of their cliente
sosc-axi ventas email 933742304 --email ana@example.com
```

Each venta gets a `uniqueid` (a fresh UUID unless the JSON has one), so retrying with the same one does not create it twice. Use a test CUIT while trying this out.

## Recording cobros and pagos

`cobros` and `pagos` record money in from a cliente and money out to a proveedor, from a JSON body shaped like `PUT /cobro` (or `/pago`) in the [API docs](#api-spec). `idcuenta` is the main caja or banco cuenta and defaults to the company setting. `imputaciones` split the amount across fondos (`fv` amount, `cuid` cuenta id, defaulting to `idcuenta`):

```sh
sosc-axi cobros view 983287243 --body > cobro.json   # as the JSON create and update take
sosc-axi cobros create --file cobro.json --dry-run   # validate and show the request, send nothing
sosc-axi pagos update 973955919 --file pago.json     # replaces the full imputaciones list
sosc-axi pagos delete 973955919 --yes                # marks it deleted; a second delete is a no-op
```

`update` keeps the existing date, number, cliente/proveedor, centro de costo, memo and currency if omitted. The CLI requires a non-empty `imputaciones` list on both `create` and `update`. On `update`, send the complete list: it replaces every previous row. The raw API clears those rows if the list is omitted; the CLI rejects that request. On `create`, `idcomprobante` can link a cobro to a venta or a pago to a compra for the same cliente or proveedor.

`update` and `delete` check the id is a cobro (or a pago) first. `delete` marks it deleted: listings leave it out, `view` shows it with the date, and `update` refuses it.

## Recording compras

`compras` records purchases from a JSON body shaped like `PUT /compra` in the [API docs](#api-spec). Each imputacion books `imputa` rows (`i` concepto such as `neto` or `percepcioniva`, `a` IVA rate, `v` amount) on its cuenta (`cuid`); SOS Contador computes the IVA. A row's own `cuid` overrides that cuenta, and rows without one go on the first imputacion's `cuid`, so give each row its own:

```sh
sosc-axi compras view 931760031 --body > compra.json   # as the JSON create and update take
sosc-axi compras create --file compra.json --dry-run   # validate and show the request, send nothing
sosc-axi compras update 931760031 --file compra.json   # replace it with the whole JSON
sosc-axi compras delete 931760031 --yes                # marks it deleted; a second delete is a no-op
```

`view --body` includes products and leaves out the `neto` rows SOS Contador regenerates from them. Separately booked amounts stay in `imputaciones`. The export fails if the product fields or their generated rows cannot be recovered from the detail.

`fcncnd` is one letter (`F`, `C` nota de crédito, `D` nota de débito, `R` recibo). `fechaiva` is required, and the API does not return it, so `--body` sets it to `fecha`. The API does not refuse a repeated número. `update` and `delete` check the id is a compra first; deleted ones behave like deleted cobros.

## Cuenta corriente

Balances per cliente or proveedor for the active CUIT, and the movements of one:

```sh
sosc-axi cuentacorriente                               # balance per cliente, this year
sosc-axi cuentacorriente --proveedores --pendientes    # unmatched supplier movements
sosc-axi cuentacorriente --centrocosto 51106           # balance per cliente in one cost center
sosc-axi cuentacorriente --clipro 25101884 --desde 2025-01-01   # movements with a running saldo
```

`--desde` defaults to January 1 of this year and `--hasta` to today; earlier movements fold into a "Saldo anterior" row.

## IVA and AFIP e-ventanilla

Tax reports and the AFIP inbox for the active CUIT:

```sh
sosc-axi libroiva ventas --mes 09                 # September Libro IVA Ventas, with totals excluding deleted comprobantes
sosc-axi libroiva compras --ejercicio 2025        # the whole 2025 ejercicio
sosc-axi iva --mes 09                             # F2002: fiscal activity, pagos a cuenta and saldo anterior
sosc-axi eventanilla                              # AFIP communications of the last 30 days
```

`--ejercicio` defaults to this year and `--mes` (01-12) narrows it to one month. AFIP serves e-ventanilla only for the last 90 days, counted from today. `sosc-axi <command> --help` lists every flag.

## Contabilidad

The books of the active CUIT:

```sh
sosc-axi asientos --periodo mes_anterior          # manual journal entries, 50 per page
sosc-axi asientos view 951099901                  # one asiento with its imputaciones
sosc-axi asientos view 951099901 --body > a.json  # as the JSON create and update take
sosc-axi asientos create --file a.json --dry-run  # validate (debe = haber) and show the request
sosc-axi asientos update 951099901 --file a.json  # replace it with the whole JSON
sosc-axi asientos delete 951099901 --yes
sosc-axi movimientos --periodo mes                # movimientos de fondos (cash and bank moves)
sosc-axi movimientos create --file m.json         # same JSON as asientos; shows in Movimiento de fondos
sosc-axi movimientos archive 527400823
sosc-axi mayor 01.01.01.003.001                   # libro mayor of one cuenta, whole ejercicio
sosc-axi mayor 01.01.01 --ejercicio 2025          # every cuenta under a rubro
sosc-axi sumasysaldos --desde 2026-09-01 --hasta 2026-09-30   # trial balance with totals
```

Ventas, compras, cobros, pagos and movimientos book their own asientos: `asientos view` shows them, but `update` and `delete` only touch manual ones. Book cash and bank moves (deposits, transfers between caja and banco) as `movimientos`, not `asientos`: only movimientos show in the web Movimiento de fondos screen. `movimientos` takes the same subcommands and JSON as `asientos`, plus `archive`. `view --body` refuses entries with amounts of more than 2 decimals (the API stores some): they cannot round-trip through `--file`.

`asientos` and `mayor` accept `--desde AAAA-MM-DD --hasta AAAA-MM-DD`, both dates included. Use the pair instead of `asientos --periodo` or `mayor --ejercicio`. `asientos --periodo` includes `anio` (this calendar year); without dates, `mayor` covers the whole ejercicio (default this year). `sumasysaldos` balances start at 0 on `--desde`: the asiento de apertura only counts from the start of the ejercicio.

## Clientes, productos, cuentas and centros de costo

Master data of the active CUIT, read-only:

```sh
sosc-axi clientes                                 # clientes and proveedores, 50 per page, tagged cliente or proveedor
sosc-axi clientes --buscar "Banco de Galicia"     # server-side search, also works with --tipo
sosc-axi clientes --tipo proveedor --pagina 2     # proveedor-only rows
sosc-axi productos                                # id, price and IVA rate
sosc-axi puntosventa                              # number and name
sosc-axi cuentas                                  # plan de cuentas: ids for asientos, codes for mayor, tipo
sosc-axi cuentas banco                            # only cuentas whose code, name or rubro match
sosc-axi centroscosto
sosc-axi modificadores                            # grupos de modificadores with their product IDs
```

The API cannot distinguish cliente-only rows from dual-role rows. Both are labeled `cliente` and excluded by `clientes --tipo proveedor`. Use the unfiltered `clientes` listing to find a known dual-role proveedor's ID.

Without `--tipo`, `clientes` also scans the cliente list to label the requested rows. If the cliente list spans more than 50 non-empty API pages (2,500 rows at 50 per page), the command fails with `API_ERROR`. Use `--tipo cliente` to list clientes without classifying roles, or `--tipo proveedor` to list proveedor-only rows. `--tipo proveedor` scans both the combined and cliente lists on each request to paginate the filtered results, without the 50-page cap.

Reference tables, read-only (`provincias`, `actividades` and `tipos` work right after login, no CUIT needed):

```sh
sosc-axi unidades                                 # units of measure available to the active CUIT
sosc-axi provincias                               # ids for idprovinciaiibb
sosc-axi provincias "Buenos Aires"                # server-side search
sosc-axi indices                                  # índices de ajuste por inflación per month, with axic/axii
sosc-axi actividades panaderia                    # AFIP actividades by description: code and name
sosc-axi tipos condicioniva                       # id and name of a parameter table; `tipos --help` lists the modulos
sosc-axi tipos creditofiscal bienes
```

`actividades` and `tipos` searches drop accents: the API finds nothing when the text has them. Without search text, these commands and `provincias` list everything.

## API spec

`openapi/sos-contador.openapi.yaml` is the official OpenAPI spec of the API Comunidad ([docs](https://api.sos-contador.com/docs/legacy)), converted to YAML. Do not edit it by hand. Its request examples show the raw API and may not pass CLI validation; for the JSON `create` and `update` take, see each command's `--help`, and `view <id> --body` for `cobros`, `pagos` and `compras`.

```sh
bun run sync:openapi            # fetch upstream and regenerate
bun run sync:openapi --check    # fail if stale
```

A weekly GitHub Action opens a PR when upstream changes.

## Development

Bun is the dev toolchain; the published binary runs on **Node >= 20** (that is what `npx` uses), so `src/` must stick to `node:*` APIs.

```sh
bun install
bun run dev -- <command>   # run from source
bun test
bun run typecheck
bun run lint               # Biome lint + format check (lint:fix to apply)
bun run build              # dist/sosc-axi.js
bun run mutate             # Stryker mutation testing (~10 min), report in reports/mutation/
```

## Agent skill

`skills/sosc-axi/SKILL.md` ships in the npm package and the repo so agents know when to reach for the CLI. It is a short stub that points at `sosc-axi --help` (which never goes stale) and is generated from `src/skill.ts`:

```sh
bun run build:skill            # regenerate after changing src/skill.ts or the CLI description
bun run build:skill --check    # fail if stale (also covered by bun test)
```

## Releases

Releases are cut by [release-please](https://github.com/googleapis/release-please) from [Conventional Commits](https://www.conventionalcommits.org) on `main` and published to npm `latest`. While on 0.x:

- `fix:`, `feat:` -> patch (`0.1.1` -> `0.1.2`)
- `feat!:` / `BREAKING CHANGE:` -> minor (`0.1.x` -> `0.2.0`)
- `docs:`, `chore:`, `ci:`, `test:`, `refactor:` -> no release on their own

Every push to `main` updates a release PR with the next version and the `CHANGELOG.md` entry. Merging it tags the release, creates the GitHub release and publishes to npm with provenance. `CHANGELOG.md` and `.release-please-manifest.json` are generated, never edit them (CI rejects PRs that do).

## License

MIT
