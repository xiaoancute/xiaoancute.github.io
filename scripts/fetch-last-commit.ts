/**
 * 取站点仓库最近一次提交时间，写入 src/constants/last-commit.json。
 * 侧栏「最后活动」用这个值——只要有 commit（不管是不是发文章）就会刷新。
 *
 * 构建时运行；失败不中断构建，保留上一次的结果。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const OUTPUT = "src/constants/last-commit.json";

async function main() {
	const { stdout } = await run("git", [
		"log",
		"-1",
		"--format=%cI%n%h%n%s",
	]);
	const [date, short, ...rest] = stdout.trim().split("\n");
	if (!date) throw new Error("git log returned nothing");

	const payload = {
		date,
		short,
		subject: rest.join(" ").slice(0, 80),
	};
	await fs.writeFile(OUTPUT, JSON.stringify(payload, null, "\t") + "\n", "utf-8");
	console.log(`[fetch-last-commit] ${date} (${short})`);
}

main().catch((error) => {
	console.warn(`[fetch-last-commit] skipped: ${error}`);
});
