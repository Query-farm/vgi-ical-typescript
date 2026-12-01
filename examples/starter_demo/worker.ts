/**
 * The worker entry point.
 *
 *   bin/vgi-ical-worker                      # stdio: what DuckDB launches by default
 *   bin/vgi-ical-worker --http --port 8000   # HTTP: for Docker / hosted deploys
 *   bin/vgi-ical-worker --help
 *
 * Attach it from DuckDB:
 *
 *   ATTACH 'ical' (TYPE vgi, LOCATION '/abs/path/to/bin/vgi-ical-worker');
 */

import { serve } from "../../src/cli.ts";
import { CATALOG } from "./catalog.ts";
import { CATALOG_DOC_LLM, SOURCE_URL, VERSION } from "./meta.ts";

if (import.meta.main) {
  serve(CATALOG, { version: VERSION, doc: CATALOG_DOC_LLM, repositoryUrl: SOURCE_URL });
}
