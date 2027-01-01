import assert from "node:assert/strict";
import test from "node:test";
import { buildScriptCsv, scriptFilename } from "./scriptCsv";

test("quotes, line breaks and formulas are safe in the spreadsheet", () => {
  const csv = buildScriptCsv([
    { id: "a", picture: 'A "blue" door\nopens', sound: "=1+1", seconds: 4 },
    { id: "b", picture: "Café", sound: "" },
  ]);
  assert.equal(
    csv,
    '\uFEFFScene,Seconds,We see,We hear\r\n1,4,"A ""blue"" door\nopens","\'=1+1"\r\n2,3,"Café",""',
  );
});

test("file names", () => {
  assert.equal(scriptFilename("Café Norte: otoño"), "cafe-norte-otono.csv");
  assert.equal(scriptFilename("日本"), "script.csv");
});
