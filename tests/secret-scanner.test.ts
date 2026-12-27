import { expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
it("detects later token patterns and reports locations without exposing values", () => {
  const dir=mkdtempSync(join(tmpdir(),"telemat-scanner-test-"));
  const scanner=resolve("scripts/check-secrets.sh");
  const fakeToken="gh" + "p_" + "x".repeat(40);
  try {
    execFileSync("git",["init","-q"],{cwd:dir});
    writeFileSync(join(dir,"fixture.ts"),`const token = '${fakeToken}';\n`);
    execFileSync("git",["add","fixture.ts"],{cwd:dir});
    const result=spawnSync("bash",[scanner],{cwd:dir,encoding:"utf8"});
    const output=result.stdout+result.stderr;
    expect(result.status).toBe(1);
    expect(output).toContain("fixture.ts:1");
    expect(output).not.toContain(fakeToken);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
