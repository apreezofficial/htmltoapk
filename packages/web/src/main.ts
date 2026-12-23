#!/usr/bin/env node
import { createWebServer } from "./server.js";

const port = Number(process.env.PORT ?? 4173);
createWebServer().listen(port, "127.0.0.1", () => console.log(`Converter running at http://localhost:${port}`));
