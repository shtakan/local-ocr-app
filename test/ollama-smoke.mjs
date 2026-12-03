import { readFile } from "node:fs/promises";
import { extractJsonPayload } from "../src/json-utils.js";

const MODEL = process.env.OLLAMA_MODEL || "qwen2.5vl:7b";
const URL = "http://localhost:11434/api/generate";
const imagePath = process.argv[2] || "docs/receipt-test.png";

const bytes = await readFile(imagePath);
const started = Date.now();
console.log("image:", imagePath, bytes.length, "bytes; model:", MODEL);

const response = await fetch(URL, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model: MODEL,
    prompt: "Extract data to JSON format",
    images: [bytes.toString("base64")],
    stream: false,
    options: { temperature: 0 },
  }),
  signal: AbortSignal.timeout(240000),
});

const raw = await response.text();
if (!response.ok) {
  console.error("HTTP", response.status, raw.slice(0, 800));
  process.exit(1);
}

const payload = JSON.parse(raw);
const result = extractJsonPayload(payload.response || "");
console.log("elapsed:", ((Date.now() - started) / 1000).toFixed(1), "s");
console.log("raw response:\n" + (payload.response || "").trim());
console.log("\ncleaned JSON ok:", result.ok);
console.log(result.ok ? result.pretty : result.error);
if (!result.ok) process.exit(2);
