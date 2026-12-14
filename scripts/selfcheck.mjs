import { existsSync, readFileSync } from "node:fs";

const required = [
  "package.json",
  "cordis.patch.yml",
  "lib/index.mjs",
  "lib/core.mjs",
  "README.md",
  "README.en.md",
  "LICENSE",
  "CHANGELOG.md",
];

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`ok   ${name}`);
  else {
    failures += 1;
    console.error(`FAIL ${name}`);
  }
}

for (const f of required) check(`file ${f}`, existsSync(f));

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
check("name is dsh-windows-mcp-guard", pkg.name === "dsh-windows-mcp-guard");
check("version semver", /^\d+\.\d+\.\d+/.test(pkg.version));
check("license MIT", pkg.license === "MIT");
check("type module", pkg.type === "module");
check("main file exists", existsSync(pkg.main.replace(/^\.\//, "")));
check("files includes lib", Array.isArray(pkg.files) && pkg.files.includes("lib"));
check("files includes cordis.patch.yml", pkg.files?.includes("cordis.patch.yml"));
check("files includes LICENSE", pkg.files?.includes("LICENSE"));
check("dsh.bundle.patch", pkg.dsh?.bundle?.patch === "./cordis.patch.yml");
check("keywords >= 3", Array.isArray(pkg.keywords) && pkg.keywords.length >= 3);
check("engines.dsh declared", typeof pkg.engines?.dsh === "string" && pkg.engines.dsh.length > 0);
check("peer dsh-tools declared", typeof pkg.peerDependencies?.["@deepseek-ai/dsh-tools"] === "string");
check("peer schemastery declared", typeof pkg.peerDependencies?.["@deepseek-ai/schemastery"] === "string");
check("homepage set", typeof pkg.homepage === "string" && pkg.homepage.includes("github.com"));
check("repository set", typeof pkg.repository?.url === "string");

const index = readFileSync("lib/index.mjs", "utf8");
check("apply exported", /export function apply\(ctx/.test(index));
check("defineTool used", /defineTool/.test(index));
check("Config exported", /export const Config\s*=\s*Schema/.test(index));
check("tool windows_mcp_guard registered", index.includes('"windows_mcp_guard"'));
check("patrol via ctx.effect", /ctx\.effect\(/.test(index));

const readme = readFileSync("README.md", "utf8");
check("README(zh) has 安装", readme.includes("## 安装"));
check("README(zh) has 功能", readme.includes("## 功能"));
check("README(zh) has 配置", readme.includes("## 配置"));
check("README(zh) has 示例", readme.includes("## 示例"));
check("README(zh) has 相关插件", readme.includes("## 相关插件"));
check("README(zh) has AI 生成声明", readme.includes("AI 生成声明"));
check("README(zh) length > 2000", readme.length > 2000);
check("README(zh) links English file", readme.includes("README.en.md"));
check("README(zh) has standard install command", /dsh plugin( --profile \S+)? add dsh-windows-mcp-guard/.test(readme));

const readmeEn = readFileSync("README.en.md", "utf8");
check("README(en) has Install", readmeEn.includes("## Install"));
check("README(en) has Features", readmeEn.includes("## Features"));
check("README(en) has Configuration", readmeEn.includes("## Configuration"));
check("README(en) has Examples", readmeEn.includes("## Examples"));
check("README(en) has Related plugins", readmeEn.includes("## Related plugins"));
check("README(en) links Chinese file", readmeEn.includes("README.md"));

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
