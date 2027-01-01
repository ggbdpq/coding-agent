import process from "process";
import { desktop } from "./desktop";
desktop("asset:/backend/bin/tcode.js",process.platform==="windows"?"asset:/backend/gcode.exe":"asset:/backend/gcode");
