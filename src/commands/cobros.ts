import { cobropago, writeHelp } from "../cobropago.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi cobros [--periodo <periodo> | --desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
${writeHelp("cobros")}Lists the collections (money in) of the active CUIT (\`sosc-axi cuits use\` selects it).
examples:
  sosc-axi cobros
  sosc-axi cobros --periodo mes_anterior --pagina 2
  sosc-axi cobros --desde 2026-09-01 --hasta 2026-09-30
  sosc-axi cobros view 945761326
  sosc-axi cobros view 945761326 --body > cobro.json
  sosc-axi cobros create --file cobro.json --dry-run
  sosc-axi cobros delete 945761326 --yes
`;

export const cobros: Command = {
  name: "cobros",
  summary: "List collections (money in) of the active CUIT; view, create, update and delete manage them",
  help,
  module: "Cobros",
  run: cobropago("cobros"),
};
