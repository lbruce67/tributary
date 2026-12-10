import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tributary-test-"));
process.env.TRIBUTARY_DATA_DIR = dir;
process.env.LOG_LEVEL = "silent";
