import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { extractWorkOrderFromSignals } from "../src/lib/extractors";
import type { SampleId } from "../src/lib/sampleData";
import { loadPartsCatalog } from "../src/lib/xlsxLoader";

async function main() {
  const catalog = loadPartsCatalog();
  const outDir = join(process.cwd(), "outputs");
  mkdirSync(outDir, { recursive: true });

  const scenarios: SampleId[] = ["invincible", "tidelines", "costa"];

  for (const sampleId of scenarios) {
    const { workOrder, raw_text } = await extractWorkOrderFromSignals({
      sampleId,
      partsCatalog: catalog.parts,
      catalogLoadSource: catalog.source,
    });
    writeFileSync(
      join(outDir, `draft-${sampleId}.json`),
      `${JSON.stringify(workOrder, null, 2)}\n`,
    );
    writeFileSync(
      join(outDir, `raw-text-${sampleId}.txt`),
      `${raw_text}\n`,
    );
  }

  console.log(`Wrote ${scenarios.length} drafts + companion raw text under ${outDir}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
