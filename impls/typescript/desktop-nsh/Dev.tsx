import process from "process";
import { desktop } from "./desktop";
desktop(process.env.TCODE_NSH_CLI, process.env.GCODE_NSH_CLI);
