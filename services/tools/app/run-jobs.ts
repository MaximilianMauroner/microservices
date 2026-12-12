import { loadPlatformConfig } from "../platform/config.js";
import { startJobs } from "./jobs.js";

const config = loadPlatformConfig();
if (config.readOnly) throw new Error("Scheduled work requires a writable environment");
const jobs = startJobs(config, true);
if (!await jobs.close()) process.exitCode = 1;
