/**
 * 生成拼音搜索索引：dist/search-pinyin.json
 * 让站内搜索支持输入 "xiangmu" 搜到「项目」。
 * 在 astro build 之后运行（输出到站点根目录）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { pinyin } from "pinyin-pro";
import { resolveSiteRoot } from "./site-root";

const siteRoot = resolveSiteRoot();

interface Entry {
	url: string;
	title: string;
	/** 全拼连写 */
	j: string;
	/** 分词全拼 */
	s: string;
	/** 首字母 */
	i: string;
}

async function walk(dir: string): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "pagefind" || entry.name.startsWith("_")) continue;
			files.push(...(await walk(full)));
		} else if (entry.name === "index.html") {
			files.push(full);
		}
	}
	return files;
}

function extractTitle(html: string): string | null {
	const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
	const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const raw = (h1 ? h1[1] : title ? title[1] : "").replace(/<[^>]+>/g, " ");
	const clean = raw.replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
	return clean || null;
}

function pinyinTokens(text: string): { j: string; s: string; i: string } | null {
	const syllables = pinyin(text, { type: "array", toneType: "none", nonZh: "removed" });
	if (!syllables.length) return null;
	return {
		j: syllables.join(""),
		s: syllables.join(" "),
		i: syllables.map((x) => x[0]).join(""),
	};
}

async function main() {
	const files = await walk(siteRoot);
	const entries: Entry[] = [];
	for (const file of files) {
		const rel = path.relative(siteRoot, file).split(path.sep).join("/");
		const url = "/" + rel.replace(/index\.html$/, "");
		if (url.startsWith("/pagefind") || url.startsWith("/api/")) continue;
		const html = await fs.readFile(file, "utf-8");
		const title = extractTitle(html);
		if (!title) continue;
		const py = pinyinTokens(title);
		if (!py) continue;
		entries.push({ url, title, ...py });
	}
	const out = path.join(siteRoot, "search-pinyin.json");
	await fs.writeFile(out, JSON.stringify(entries, null, "\t") + "\n", "utf-8");
	console.log(`[generate-search-pinyin] ${entries.length} entries → ${out}`);
}

main().catch((error) => {
	console.warn(`[generate-search-pinyin] skipped: ${error}`);
});
